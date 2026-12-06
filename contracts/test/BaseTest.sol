// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {QuvaVault} from "../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../src/QuvaVaultFactory.sol";
import {IQuvaVault} from "../src/interfaces/IQuvaVault.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @notice Shared setup: a MockUSDC (tUSD8 stand-in), the factory, one vault owned by `owner` with `agent`
///         as agent 1.
abstract contract BaseTest is Test {
    MockUSDC internal usdc;
    QuvaVault internal implementation;
    QuvaVaultFactory internal factory;
    QuvaVault internal vault;

    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal stranger = makeAddr("stranger");
    address internal relayer = makeAddr("relayer");
    address internal sellerA = makeAddr("sellerA");
    address internal sellerB = makeAddr("sellerB");
    address internal sellerC = makeAddr("sellerC");

    string internal constant ORIGIN_A = "https://a.example";
    string internal constant ORIGIN_B = "https://b.example";
    string internal constant ORIGIN_C = "https://c.example";
    bytes32 internal constant RESOURCE = keccak256("GET https://a.example/data");

    uint256 internal constant DAILY_CAP = 100e6;
    uint256 internal constant THRESHOLD = 2e6;
    uint256 internal constant MAX_PER_MINUTE = 10;
    uint256 internal constant WINDOW = 300;
    uint256 internal constant FUNDED = 50e6;

    uint256 internal constant AGENT_ID = 1;
    uint256 internal constant BUDGET = 10e6;
    uint256 internal constant PRICE_A = 1e6;
    uint256 internal constant PRICE_B = 3e6;
    uint256 internal constant PRICE_C = 1e6;
    uint16 internal constant TOL = 1000;

    function setUp() public virtual {
        vm.warp(1_700_000_000);
        usdc = new MockUSDC();
        implementation = new QuvaVault();
        factory = new QuvaVaultFactory(address(usdc), address(implementation));
        vm.prank(owner);
        vault = QuvaVault(factory.createVault(agent, _config()));
        usdc.mint(address(vault), FUNDED);
    }

    // ------------------------------------------------------------ builders

    function _config() internal pure returns (IQuvaVault.Config memory) {
        return IQuvaVault.Config({
            dailyCap: DAILY_CAP,
            defaultApprovalThreshold: THRESHOLD,
            defaultMaxPerMinute: MAX_PER_MINUTE,
            breakerBlocks: 3,
            breakerWindow: WINDOW
        });
    }

    function _params() internal view returns (IQuvaVault.TaskParams memory p) {
        p.name = "Trip research";
        p.agentId = AGENT_ID;
        p.budget = BUDGET;
        p.expiry = uint64(block.timestamp + 2 hours);
        p.approvalThreshold = THRESHOLD;
        p.maxPerMinute = MAX_PER_MINUTE;
        p.sellers = new address[](3);
        p.sellers[0] = sellerA;
        p.sellers[1] = sellerB;
        p.sellers[2] = sellerC;
        p.origins = new string[](3);
        p.origins[0] = ORIGIN_A;
        p.origins[1] = ORIGIN_B;
        p.origins[2] = ORIGIN_C;
        p.originHashes = new bytes32[](3);
        for (uint256 i; i < 3; ++i) {
            p.originHashes[i] = keccak256(bytes(p.origins[i]));
        }
        p.maxPrices = new uint256[](3);
        p.maxPrices[0] = PRICE_A;
        p.maxPrices[1] = PRICE_B;
        p.maxPrices[2] = PRICE_C;
        p.tolBps = new uint16[](3);
        p.tolBps[0] = TOL;
        p.tolBps[1] = TOL;
        p.tolBps[2] = TOL;
    }

    function _createTask() internal returns (uint256) {
        return _createTask(_params());
    }

    function _createTask(IQuvaVault.TaskParams memory p) internal returns (uint256 taskId) {
        vm.prank(owner);
        taskId = vault.createTask(p);
    }

    function _originHash(address seller) internal view returns (bytes32) {
        if (seller == sellerA) return keccak256(bytes(ORIGIN_A));
        if (seller == sellerB) return keccak256(bytes(ORIGIN_B));
        if (seller == sellerC) return keccak256(bytes(ORIGIN_C));
        return keccak256("unknown");
    }

    // ------------------------------------------------------------ actions

    struct Result {
        IQuvaVault.Outcome outcome;
        uint8 code;
        bytes32 paymentId;
        bytes32 requestId;
    }

    function _auth(uint256 taskId, address seller, uint256 amount) internal returns (Result memory r) {
        return _auth(taskId, seller, amount, RESOURCE);
    }

    function _auth(uint256 taskId, address seller, uint256 amount, bytes32 resourceHash)
        internal
        returns (Result memory r)
    {
        vm.prank(agent);
        (r.outcome, r.code, r.paymentId, r.requestId) =
            vault.authorize(taskId, seller, amount, _originHash(seller), resourceHash, block.timestamp + 300);
    }

    /// @dev Authorises a payment to a seller the vault has not paid before: request, owner approves, retry.
    function _authFirst(uint256 taskId, address seller, uint256 amount) internal returns (bytes32 paymentId) {
        Result memory r = _auth(taskId, seller, amount);
        if (r.outcome == IQuvaVault.Outcome.NeedsApproval) {
            vm.prank(owner);
            vault.approve(r.requestId);
            r = _auth(taskId, seller, amount);
        }
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.Authorized), "not authorized");
        return r.paymentId;
    }

    /// @dev A third party pulls an authorised payment with the bytes-signature overload.
    function _collect(bytes32 paymentId) internal {
        (, address seller, uint256 amount, uint64 validBefore,,) = vault.payments(paymentId);
        vm.prank(relayer);
        usdc.transferWithAuthorization(address(vault), seller, amount, 0, validBefore, paymentId, hex"01");
    }

    /// @dev Same as _collect, but expects USDC to refuse the transfer.
    function _collectExpectRevert(bytes32 paymentId) internal {
        (, address seller, uint256 amount, uint64 validBefore,,) = vault.payments(paymentId);
        vm.prank(relayer);
        vm.expectRevert();
        usdc.transferWithAuthorization(address(vault), seller, amount, 0, validBefore, paymentId, hex"01");
    }

    function _expectedDigest(address seller, uint256 amount, uint256 validBefore, bytes32 nonce)
        internal
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), address(vault), seller, amount, 0, validBefore, nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }

    function _task(uint256 taskId)
        internal
        view
        returns (uint256 budget, uint256 spent, uint256 reserved, bool paused, bool closed)
    {
        (, budget, spent, reserved,,,, paused, closed,,) = vault.tasks(taskId);
    }
}
