// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QuvaVault} from "../../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../../src/QuvaVaultFactory.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";
import {IUSDC} from "../../src/interfaces/IUSDC.sol";
import {AuthCaptureEscrow} from "commerce-payments/AuthCaptureEscrow.sol";

/// @notice Base Sepolia fork: a vault authorises a payment and a third party settles it with the real USDC
///         transferWithAuthorization (bytes-signature overload). Runs only when BASE_SEPOLIA_RPC is set.
contract SettlementForkTest is Test {
    IUSDC internal usdc;
    QuvaVault internal vault;
    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal seller = makeAddr("seller");
    address internal relayer = makeAddr("relayer");
    address internal operator = makeAddr("operator");
    AuthCaptureEscrow internal escrow;
    address internal collector;
    string internal constant ORIGIN = "https://seller.example";

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 84532);
        usdc = IUSDC(vm.envAddress("USDC_ADDRESS"));

        escrow = AuthCaptureEscrow(vm.envAddress("AUTH_CAPTURE_ESCROW"));
        collector = vm.envAddress("ERC3009_COLLECTOR");
        QuvaVault implementation = new QuvaVault(address(escrow), collector);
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
        assertEq(usdc.balanceOf(address(vault)), 10e6, "deal() on the USDC proxy failed");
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

        // A third party submits the authorisation to the real USDC with a placeholder signature.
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

    /// @notice SPEC 11 against the real commerce-payments v1.1 escrow and collector: the operator moves the
    ///         payment into escrow with the vault's ReceiveWithAuthorization, captures part, the vault reclaims the rest.
    function test_fork_authCaptureThroughRealEscrow() public {
        (uint256 taskId, bytes32 originHash) = _task();
        vm.prank(owner);
        vault.setCaptureOperator(seller, operator);
        IQuvaVault.EscrowTerms memory terms = IQuvaVault.EscrowTerms({
            operator: operator,
            authorizationExpiry: uint48(block.timestamp + 30 minutes),
            refundExpiry: uint48(block.timestamp + 1 days),
            receiverAuthorizer: makeAddr("receiverAuthorizer")
        });
        bytes32 resource = keccak256("GET https://seller.example/history");
        uint256 validBefore = block.timestamp + 300;

        vm.prank(agent);
        (IQuvaVault.Outcome outcome,,, bytes32 requestId) =
            vault.authorizeEscrow(taskId, seller, 1e6, originHash, resource, validBefore, terms);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        vm.prank(owner);
        vault.approve(requestId);
        vm.prank(agent);
        bytes32 paymentId;
        (outcome,, paymentId,) = vault.authorizeEscrow(taskId, seller, 1e6, originHash, resource, validBefore, terms);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.Authorized));

        AuthCaptureEscrow.PaymentInfo memory info =
            abi.decode(abi.encode(vault.paymentInfo(paymentId)), (AuthCaptureEscrow.PaymentInfo));
        vm.prank(operator);
        escrow.authorize(info, 1e6, collector, hex"01");
        assertEq(usdc.balanceOf(address(vault)), 9e6);
        vault.settle(paymentId);

        vm.prank(operator);
        escrow.capture(info, 0.25e6, 0, address(0));
        assertEq(usdc.balanceOf(seller), 0.25e6);

        vm.warp(terms.authorizationExpiry);
        vault.reclaim(paymentId);
        assertEq(usdc.balanceOf(address(vault)), 9.75e6);
        (,,,,, IQuvaVault.PaymentStatus status) = vault.payments(paymentId);
        assertEq(uint8(status), uint8(IQuvaVault.PaymentStatus.Returned));
    }
}
