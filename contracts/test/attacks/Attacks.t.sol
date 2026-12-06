// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BaseTest} from "../BaseTest.sol";
import {QuvaVault} from "../../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../../src/QuvaVaultFactory.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {ReentrantUSDC} from "../mocks/ReentrantUSDC.sol";
import {AuthCaptureEscrow} from "commerce-payments/AuthCaptureEscrow.sol";

/// @notice One test per attack in SPEC section 5.
contract AttacksTest is BaseTest {
    uint256 internal taskId;
    address internal attacker = makeAddr("attacker");

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
    }

    /// Prompt-injected payee: a page tells the agent to pay the attacker. The vault refuses, whatever origin
    /// the agent claims.
    function test_attack_promptInjectedPayee() public {
        vm.startPrank(agent);
        (IQuvaVault.Outcome o1, uint8 c1,,) = vault.authorize(
            taskId, attacker, 1e6, keccak256("https://attacker.example"), RESOURCE, block.timestamp + 300
        );
        // Spoofing a listed seller's origin does not help: the address is what gets paid.
        (IQuvaVault.Outcome o2, uint8 c2,,) =
            vault.authorize(taskId, attacker, 1e6, keccak256(bytes(ORIGIN_A)), RESOURCE, block.timestamp + 300);
        vm.stopPrank();
        assertEq(uint8(o1), uint8(IQuvaVault.Outcome.Blocked));
        assertEq(uint8(o2), uint8(IQuvaVault.Outcome.Blocked));
        assertEq(c1, vault.PAYEE_NOT_ALLOWED());
        assertEq(c2, vault.PAYEE_NOT_ALLOWED());
        assertEq(vault.totalReserved(), 0);
        assertEq(usdc.balanceOf(address(vault)), FUNDED);
    }

    /// Leaked agent key: the thief can only spend like the agent, within the task's limits.
    function test_attack_leakedAgentKeySpendsOnlyWithinLimits() public {
        _authFirst(taskId, sellerA, 1e6); // seller already known
        uint256 authorized = 1e6;
        for (uint256 i; i < 50; ++i) {
            vm.warp(block.timestamp + 61); // dodge the per-minute limit
            Result memory r = _auth(taskId, sellerA, 1.1e6);
            if (r.outcome == IQuvaVault.Outcome.Authorized) {
                _collect(r.paymentId);
                vault.settle(r.paymentId);
                authorized += 1.1e6;
            }
        }
        (uint256 budget, uint256 spent, uint256 reserved,,) = _task(taskId);
        assertLe(spent + reserved, budget);
        assertLe(authorized, BUDGET);
        assertGe(usdc.balanceOf(address(vault)), FUNDED - BUDGET);
        // The budget is spent, so more is blocked; on a fresh task, anything above the approval amount still
        // needs the owner.
        assertEq(uint8(_auth(taskId, sellerC, 1e6).outcome), uint8(IQuvaVault.Outcome.Blocked));
        uint256 fresh = _createTask();
        assertEq(uint8(_auth(fresh, sellerB, 2.5e6).outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        // And the thief can never pay itself.
        assertEq(uint8(_auth(taskId, agent, 1e6).outcome), uint8(IQuvaVault.Outcome.Blocked));
    }

    /// The agent cannot pass a digest or a permit: authorize takes none, and the vault validates nothing it
    /// did not build itself.
    function test_attack_forgedDigestOrPermitFails() public {
        bytes32 permitLike = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), keccak256("Permit")));
        assertEq(vault.isValidSignature(permitLike, hex"01"), bytes4(0xffffffff));

        // A self-built TransferWithAuthorization to the attacker is rejected by USDC through ERC-1271.
        bytes32 nonce = keccak256("forged");
        bytes32 forged = _expectedDigest(attacker, 1e6, block.timestamp + 300, nonce);
        assertEq(vault.isValidSignature(forged, hex"01"), bytes4(0xffffffff));
        vm.prank(agent);
        vm.expectRevert(MockUSDC.InvalidSignature.selector);
        usdc.transferWithAuthorization(address(vault), attacker, 1e6, 0, block.timestamp + 300, nonce, hex"01");

        // Reusing a real paymentId with another recipient or amount also fails.
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        (,,, uint64 validBefore,,) = vault.payments(paymentId);
        vm.prank(agent);
        vm.expectRevert(MockUSDC.InvalidSignature.selector);
        usdc.transferWithAuthorization(address(vault), attacker, 1e6, 0, validBefore, paymentId, hex"01");
        vm.prank(agent);
        vm.expectRevert(MockUSDC.InvalidSignature.selector);
        usdc.transferWithAuthorization(address(vault), sellerA, 1e6 + 1, 0, validBefore, paymentId, hex"01");
    }

    /// Agent self-refund: there is no path that moves money to the agent.
    function test_attack_agentSelfRefundHasNoPath() public {
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        vm.startPrank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.withdraw(1e6);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.withdrawAll();
        vm.expectRevert(IQuvaVault.NotExpiredYet.selector);
        vault.release(paymentId);
        (bool ok,) = address(vault).call(abi.encodeWithSignature("refund(bytes32)", paymentId));
        assertFalse(ok, "no refund function");
        vm.stopPrank();
        // flagDispute moves nothing.
        vm.prank(agent);
        vault.flagDispute(paymentId, keccak256("refund me"));
        assertEq(usdc.balanceOf(agent), 0);
        assertEq(usdc.balanceOf(address(vault)), FUNDED);
    }

    /// Replayed authorisation: a used authorisation cannot be collected again, and asking again creates a new,
    /// separately capped payment.
    function test_attack_replayedAuthorisation() public {
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        _collect(paymentId);
        _collectExpectRevert(paymentId);
        assertEq(usdc.balanceOf(sellerA), 1e6);

        Result memory again = _auth(taskId, sellerA, 1e6);
        assertTrue(again.paymentId != paymentId);
        assertEq(vault.totalReserved(), 2e6);
    }

    /// Price inflation: the seller's 402 asks for more than the quote plus tolerance.
    function test_attack_priceInflation() public {
        _authFirst(taskId, sellerA, 1e6);
        Result memory r = _auth(taskId, sellerA, 7e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.Blocked));
        assertEq(r.code, vault.PRICE_ABOVE_QUOTE());
    }

    /// The agent tries every owner function.
    function test_attack_agentTriesOwnerFunctions() public {
        bytes memory e = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent);
        IQuvaVault.TaskParams memory p = _params();
        vm.startPrank(agent);
        vm.expectRevert(e);
        vault.createTask(p);
        vm.expectRevert(e);
        vault.approve(bytes32(0));
        vm.expectRevert(e);
        vault.reject(bytes32(0));
        vm.expectRevert(e);
        vault.unfreeze();
        vm.expectRevert(e);
        vault.unpauseTask(taskId);
        vm.expectRevert(e);
        vault.reallowTaskSeller(taskId, sellerA);
        vm.expectRevert(e);
        vault.rotateAgent(AGENT_ID, agent);
        vm.expectRevert(e);
        vault.confirmDispute(bytes32(0));
        vm.expectRevert(e);
        vault.proposeChange(IQuvaVault.ChangeKey.DAILY_CAP, type(uint256).max);
        vm.expectRevert(e);
        vault.cancelChange(1);
        vm.expectRevert(e);
        vault.withdraw(1);
        vm.expectRevert(e);
        vault.withdrawAll();
        vm.expectRevert(e);
        vault.transferOwnership(agent);
        vm.expectRevert(e);
        vault.renounceOwnership();
        vm.expectRevert(e);
        vault.freeze();
        vm.stopPrank();
        assertEq(vault.owner(), owner);
    }

    /// Retry storm: repeated blocked attempts pause the task, and a second task storming freezes the vault.
    function test_attack_retryStormTripsBreaker() public {
        uint256 other = _createTask();
        _auth(taskId, attacker, 1e6);
        _auth(taskId, sellerA, 9e6);
        _auth(taskId, sellerB, 9e6);
        (,,, bool paused,) = _task(taskId);
        assertTrue(paused);

        Result memory r = _auth(taskId, sellerA, 0.5e6);
        assertEq(r.code, vault.FROZEN());

        _auth(other, attacker, 1e6);
        _auth(other, sellerA, 9e6);
        _auth(other, sellerC, 9e6);
        assertTrue(vault.frozen());
    }

    /// Seller-forced pause: a seller keeps asking too much to get the task paused. Only that seller is cut off.
    function test_attack_sellerForcedPauseBlocksOnlyTheSeller() public {
        _authFirst(taskId, sellerC, 1e6);
        for (uint256 i; i < 3; ++i) {
            _auth(taskId, sellerB, 9e6);
        }
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused);
        assertFalse(vault.taskSeller(taskId, sellerB).allowed);
        assertEq(uint8(_auth(taskId, sellerC, 1e6).outcome), uint8(IQuvaVault.Outcome.Authorized));
    }

    /// Withdrawal to a non-owner is impossible: there is no recipient parameter and only the owner can call.
    function test_attack_withdrawalToNonOwnerImpossible() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, attacker));
        vault.withdraw(1e6);

        // A pending owner cannot withdraw before accepting, and the money goes to owner().
        vm.prank(owner);
        vault.transferOwnership(attacker);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, attacker));
        vault.withdraw(1e6);
        vm.prank(owner);
        vault.withdraw(1e6);
        assertEq(usdc.balanceOf(owner), 1e6);
        assertEq(usdc.balanceOf(attacker), 0);
    }

    /// Reentrancy through a malicious token: re-entering during a transfer fails.
    function test_attack_reentrancyThroughMaliciousToken() public {
        ReentrantUSDC evil = new ReentrantUSDC();
        QuvaVaultFactory evilFactory = new QuvaVaultFactory(address(evil), address(implementation));
        vm.prank(owner);
        QuvaVault evilVault = QuvaVault(evilFactory.createVault(agent, _config()));
        evil.mint(address(evilVault), 10e6);

        // During withdraw, the token re-enters withdraw and deposit.
        evil.arm(address(evilVault), abi.encodeCall(QuvaVault.withdraw, (1e6)));
        vm.prank(owner);
        evilVault.withdraw(1e6);
        assertTrue(evil.attempted());
        assertFalse(evil.reentrySucceeded());
        assertEq(bytes4(evil.reentryError()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);

        evil.arm(address(evilVault), abi.encodeCall(QuvaVault.deposit, (0)));
        vm.prank(owner);
        evilVault.withdrawAll();
        assertFalse(evil.reentrySucceeded());
        assertEq(bytes4(evil.reentryError()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(evil.balanceOf(owner), 10e6);
        assertEq(evil.balanceOf(address(evilVault)), 0);
    }

    /// A stranger calling authorize reverts: nothing is logged and the breaker is untouched.
    function test_attack_strangerCallingAuthorizeReverts() public {
        for (uint256 i; i < 3; ++i) {
            vm.prank(attacker);
            vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
            vault.authorize(taskId, attacker, 1e6, keccak256("x"), RESOURCE, block.timestamp + 300);
        }
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused);
        assertFalse(vault.frozen());
    }

    // ------------------------------------------------------- auth-capture (SPEC 11)

    /// @dev Pulls `info` into the escrow as `caller` and expects it to fail, leaving the vault untouched.
    function _escrowPullFails(address caller, AuthCaptureEscrow.PaymentInfo memory info) internal {
        uint256 balance = usdc.balanceOf(address(vault));
        vm.prank(caller);
        vm.expectRevert();
        escrow.authorize(info, info.maxAmount, address(collector), hex"01");
        assertEq(usdc.balanceOf(address(vault)), balance);
    }

    /// Redirected receiver: the operator (or anyone) rebuilds the approved PaymentInfo with the attacker as
    /// receiver. The payer-agnostic hash, and so the EIP-3009 nonce, changes, so the vault's signature fails.
    function test_attack_escrowRedirectedReceiver() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        info.receiver = attacker;
        _escrowPullFails(operator, info);

        // The honest PaymentInfo still works, and captures can only go to the listed seller.
        _escrowCollect(paymentId);
        info = _info(paymentId);
        vm.prank(operator);
        escrow.capture(info, 1e6, 0, address(0));
        assertEq(usdc.balanceOf(sellerA), 1e6);
        assertEq(usdc.balanceOf(attacker), 0);
    }

    /// Wrong operator: an unregistered operator cannot get an authorisation from the agent (code 7), and
    /// cannot use the registered operator's authorisation either (the escrow checks the sender, and swapping
    /// the operator in PaymentInfo changes the nonce).
    function test_attack_escrowWrongOperator() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);

        IQuvaVault.EscrowTerms memory t = _terms();
        t.operator = attacker;
        Result memory r = _authEscrow(taskId, sellerA, 1e6, t);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.Blocked));
        assertEq(r.code, vault.OPERATOR_NOT_ALLOWED());

        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        _escrowPullFails(attacker, info); // onlySender(operator)
        info.operator = attacker;
        _escrowPullFails(attacker, info); // nonce mismatch

        _escrowCollect(paymentId);
        info = _info(paymentId);
        vm.prank(attacker);
        vm.expectRevert();
        escrow.capture(info, 1e6, 0, address(0));
        vm.prank(attacker);
        vm.expectRevert();
        escrow.void(info);
    }

    /// Fee injection: the vault commits to zero fees. Raising the fee range or naming a fee receiver changes
    /// the nonce, and capturing with a fee breaks the committed range.
    function test_attack_escrowFeeInjection() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        info.maxFeeBps = 1000;
        info.feeReceiver = attacker;
        _escrowPullFails(operator, info);

        _escrowCollect(paymentId);
        info = _info(paymentId);
        vm.prank(operator);
        vm.expectRevert();
        escrow.capture(info, 1e6, 0.1e6, attacker);
        assertEq(usdc.balanceOf(attacker), 0);
    }

    /// The agent cannot widen the window: the capture deadline is at most an hour away and never before
    /// validBefore.
    function test_attack_escrowLongHoldRefused() public {
        vm.prank(owner);
        vault.setCaptureOperator(sellerA, operator);
        IQuvaVault.EscrowTerms memory t = _terms();
        t.authorizationExpiry = uint48(block.timestamp + 30 days);
        t.refundExpiry = t.authorizationExpiry;
        vm.expectRevert(IQuvaVault.InvalidEscrowTerms.selector);
        _authEscrow(taskId, sellerA, 1e6, t);
    }
}
