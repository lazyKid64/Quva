// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QuvaVault} from "../../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../../src/QuvaVaultFactory.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";
import {IUSDC} from "../../src/interfaces/IUSDC.sol";

/// @notice Aevum fork: a vault authorises a payment and a third party settles it with the real tUSD8
///         transferWithAuthorization (bytes-signature overload). Runs only when AEVUM_RPC is set. Forking only
///         reads the chain: it needs no tokens and sends nothing.
contract SettlementForkTest is Test {
    IUSDC internal usdc;
    QuvaVault internal vault;
    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal seller = makeAddr("seller");
    address internal relayer = makeAddr("relayer");
    string internal constant ORIGIN = "https://seller.example";

    function setUp() public {
        string memory rpc = vm.envOr("AEVUM_RPC", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 44005);
        usdc = IUSDC(vm.envAddress("TUSD8_ADDRESS"));

        QuvaVault implementation = new QuvaVault();
        QuvaVaultFactory factory = new QuvaVaultFactory(address(usdc), address(implementation));
        vm.prank(owner);
        vault = QuvaVault(
            factory.createVault(
                agent,
                IQuvaVault.Config({
                    dailyCap: 100e6,
                    defaultApprovalThreshold: 2e6,
                    defaultMaxPerMinute: 10,
                    breakerBlocks: 3,
                    breakerWindow: 300
                })
            )
        );
        deal(address(usdc), address(vault), 10e6);
        assertEq(usdc.balanceOf(address(vault)), 10e6, "deal() on the tUSD8 proxy failed");
    }

    function test_fork_authoriseThenThirdPartySettles() public {
        (uint256 taskId, bytes32 originHash) = _task();
        bytes32 resource = keccak256("GET https://seller.example/data");
        uint256 validBefore = block.timestamp + 300;

        // First payment to this seller needs the owner.
        vm.prank(agent);
        (IQuvaVault.Outcome outcome,,, bytes32 requestId) =
            vault.authorize(taskId, seller, 1e6, originHash, resource, validBefore);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        vm.prank(owner);
        vault.approve(requestId);

        vm.prank(agent);
        bytes32 paymentId;
        (outcome,, paymentId,) = vault.authorize(taskId, seller, 1e6, originHash, resource, validBefore);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.Authorized));

        // A third party submits the authorisation to the real tUSD8 with a placeholder signature.
        vm.prank(relayer);
        usdc.transferWithAuthorization(address(vault), seller, 1e6, 0, validBefore, paymentId, hex"01");
        assertEq(usdc.balanceOf(seller), 1e6);
        assertEq(usdc.balanceOf(address(vault)), 9e6);
        assertTrue(usdc.authorizationState(address(vault), paymentId));

        vault.settle(paymentId);
        (,,,,, IQuvaVault.PaymentStatus status) = vault.payments(paymentId);
        assertEq(uint8(status), uint8(IQuvaVault.PaymentStatus.Settled));
        assertEq(vault.totalReserved(), 0);
    }

    function _task() internal returns (uint256 taskId, bytes32 originHash) {
        IQuvaVault.TaskParams memory p;
        p.name = "fork";
        p.agentId = 1;
        p.budget = 5e6;
        p.expiry = uint64(block.timestamp + 1 hours);
        p.approvalThreshold = 2e6;
        p.maxPerMinute = 10;
        p.sellers = new address[](1);
        p.sellers[0] = seller;
        p.origins = new string[](1);
        p.origins[0] = ORIGIN;
        p.originHashes = new bytes32[](1);
        p.originHashes[0] = keccak256(bytes(ORIGIN));
        p.maxPrices = new uint256[](1);
        p.maxPrices[0] = 1e6;
        p.tolBps = new uint16[](1);
        vm.prank(owner);
        taskId = vault.createTask(p);
        originHash = p.originHashes[0];
    }

}
