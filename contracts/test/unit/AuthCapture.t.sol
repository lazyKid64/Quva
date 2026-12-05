// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "../BaseTest.sol";
import {QuvaVault} from "../../src/QuvaVault.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";
import {AuthCaptureEscrow} from "commerce-payments/AuthCaptureEscrow.sol";

/// @notice SPEC 11: pay on delivery through the commerce-payments escrow and its ERC-3009 collector.
contract AuthCaptureTest is BaseTest {
    uint256 internal taskId;
    uint256 internal day;

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
        day = block.timestamp / 1 days;
    }

    function _status(bytes32 paymentId) internal view returns (IQuvaVault.PaymentStatus status) {
        (,,,,, status) = vault.payments(paymentId);
    }

    function _receiveDigest(bytes32 paymentId) internal view returns (bytes32) {
        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        info.payer = address(0);
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                address(vault),
                address(collector),
                uint256(info.maxAmount),
                0,
                uint256(info.preApprovalExpiry),
                escrow.getHash(info)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }

    // -------------------------------------------------------------- happy path

    function test_escrow_authorizeCollectSettleCapture() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        assertEq(vault.approvedDigest(_receiveDigest(paymentId)), paymentId, "receive digest approved");
        assertEq(vault.isValidSignature(_receiveDigest(paymentId), hex"01"), bytes4(0x1626ba7e));

        _escrowCollect(paymentId);
        assertEq(usdc.balanceOf(address(vault)), FUNDED - 1e6);
        assertEq(vault.isValidSignature(_receiveDigest(paymentId), hex"01"), bytes4(0x1626ba7e), "still Open");

        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.PaymentEscrowed(paymentId);
        vm.prank(stranger);
        vault.settle(paymentId);
        assertEq(uint8(_status(paymentId)), uint8(IQuvaVault.PaymentStatus.Escrowed));
        assertEq(vault.isValidSignature(_receiveDigest(paymentId), hex"01"), bytes4(0xffffffff), "not Open");
        (, uint256 spent, uint256 reserved,,) = _task(taskId);
        assertEq(spent, 1e6);
        assertEq(reserved, 0);
        assertEq(vault.totalReserved(), 0);

        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        vm.prank(operator);
        escrow.capture(info, 1e6, 0, address(0));
        assertEq(usdc.balanceOf(sellerA), 1e6);
    }

    function test_escrow_emitsTermsWithPaymentInfoHash() public {
        vm.prank(owner);
        vault.setCaptureOperator(sellerA, operator);
        Result memory r = _authEscrow(taskId, sellerA, 1e6); // first payment to sellerA needs approval
        vm.prank(owner);
        vault.approve(r.requestId);

        IQuvaVault.EscrowTerms memory t = _terms();
        bytes32 expectedId = keccak256(abi.encode(address(vault), taskId, vault.paymentCounter() + 1));
        AuthCaptureEscrow.PaymentInfo memory info = AuthCaptureEscrow.PaymentInfo({
            operator: operator,
            payer: address(vault),
            receiver: sellerA,
            token: address(usdc),
            maxAmount: 1e6,
            preApprovalExpiry: uint48(block.timestamp + 300),
            authorizationExpiry: t.authorizationExpiry,
            refundExpiry: t.refundExpiry,
            minFeeBps: 0,
            maxFeeBps: 0,
            feeReceiver: address(0),
            salt: uint256(expectedId)
        });
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.PaymentEscrowTerms(
            expectedId, operator, t.authorizationExpiry, t.refundExpiry, escrow.getHash(info)
        );
        r = _authEscrow(taskId, sellerA, 1e6, t);
        assertEq(r.paymentId, expectedId);
        assertEq(escrow.getHash(_info(r.paymentId)), escrow.getHash(info));
    }

    function test_escrow_partialCaptureThenReclaim() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        _escrowCollect(paymentId);
        vault.settle(paymentId);

        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        vm.prank(operator);
        escrow.capture(info, 0.4e6, 0, address(0));

        (, uint48 authExpiry,,) = vault.escrowTerms(paymentId);
        vm.expectRevert(); // the escrow refuses before the capture deadline
        vault.reclaim(paymentId);

        vm.warp(authExpiry);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.PaymentReclaimed(paymentId, 0.6e6);
        vm.prank(stranger);
        vault.reclaim(paymentId);

        assertEq(uint8(_status(paymentId)), uint8(IQuvaVault.PaymentStatus.Returned));
        assertEq(usdc.balanceOf(address(vault)), FUNDED - 0.4e6);
        assertEq(usdc.balanceOf(sellerA), 0.4e6);
        (, uint256 spent,,,) = _task(taskId);
        assertEq(spent, 0.4e6, "uncaptured part credited back to the task");
        assertEq(vault.dayUsed(day), 0.4e6, "and to the day");
    }

    function test_escrow_fullReclaimWhenNothingCaptured() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        _escrowCollect(paymentId);
        vault.settle(paymentId);
        (, uint48 authExpiry,,) = vault.escrowTerms(paymentId);
        vm.warp(authExpiry);
        vault.reclaim(paymentId);
        assertEq(usdc.balanceOf(address(vault)), FUNDED);
        (, uint256 spent,,,) = _task(taskId);
        assertEq(spent, 0);
        assertEq(vault.dayUsed(day), 0);
    }

    function test_escrow_boundSaltWithReceiverAuthorizer() public {
        address authorizer = makeAddr("receiverAuthorizer");
        vm.prank(owner);
        vault.setCaptureOperator(sellerA, operator);
        IQuvaVault.EscrowTerms memory t = _terms();
        t.receiverAuthorizer = authorizer;
        Result memory r = _authEscrow(taskId, sellerA, 1e6, t);
        vm.prank(owner);
        vault.approve(r.requestId);
        r = _authEscrow(taskId, sellerA, 1e6, t);

        AuthCaptureEscrow.PaymentInfo memory info = _info(r.paymentId);
        assertEq(info.salt, _boundSalt(authorizer, r.paymentId));
        assertEq(vault.paymentInfo(r.paymentId).salt, info.salt, "public view matches");
        assertEq(vault.approvedDigest(_receiveDigest(r.paymentId)), r.paymentId);
        _escrowCollect(r.paymentId);
        vault.settle(r.paymentId);
        assertEq(uint8(_status(r.paymentId)), uint8(IQuvaVault.PaymentStatus.Escrowed));
    }

    function test_reclaim_afterVoidCreditsBudget() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        _escrowCollect(paymentId);
        vault.settle(paymentId);
        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        vm.prank(operator);
        escrow.void(info);
        assertEq(usdc.balanceOf(address(vault)), FUNDED, "void returned the money");

        vm.expectRevert(IQuvaVault.NotExpiredYet.selector);
        vault.reclaim(paymentId);
        vm.warp(info.authorizationExpiry);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.PaymentReclaimed(paymentId, 1e6);
        vault.reclaim(paymentId);
        assertEq(uint8(_status(paymentId)), uint8(IQuvaVault.PaymentStatus.Returned));
        (, uint256 spent,,,) = _task(taskId);
        assertEq(spent, 0);
        assertEq(vault.dayUsed(day), 0);
    }

    function test_reclaim_fullCaptureClosesAsSettled() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        _escrowCollect(paymentId);
        vault.settle(paymentId);
        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        vm.prank(operator);
        escrow.capture(info, 1e6, 0, address(0));

        vm.warp(info.authorizationExpiry);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.PaymentSettled(paymentId);
        vault.reclaim(paymentId);
        assertEq(uint8(_status(paymentId)), uint8(IQuvaVault.PaymentStatus.Settled));
        (, uint256 spent,,,) = _task(taskId);
        assertEq(spent, 1e6);
    }

    function test_reclaim_revertsUnlessEscrowed() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        vm.expectRevert(IQuvaVault.PaymentNotEscrowed.selector);
        vault.reclaim(paymentId);

        _escrowCollect(paymentId);
        vault.settle(paymentId);
        (, uint48 authExpiry,,) = vault.escrowTerms(paymentId);
        vm.warp(authExpiry);
        vault.reclaim(paymentId);
        vm.expectRevert(IQuvaVault.PaymentNotEscrowed.selector);
        vault.reclaim(paymentId);
    }

    function test_reclaim_revertsForExactPayments() public {
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        _collect(paymentId);
        vault.settle(paymentId);
        vm.expectRevert(IQuvaVault.PaymentNotEscrowed.selector);
        vault.reclaim(paymentId);
    }

    // ------------------------------------------------------- settle / release

    function test_settle_revertsBeforeCollection() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        vm.expectRevert(IQuvaVault.NonceNotUsed.selector);
        vault.settle(paymentId);
    }

    function test_release_whenNeverCollected() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        (,,, uint64 validBefore,,) = vault.payments(paymentId);
        vm.warp(validBefore);
        vault.release(paymentId);
        assertEq(uint8(_status(paymentId)), uint8(IQuvaVault.PaymentStatus.Released));
        assertEq(vault.totalReserved(), 0);
        assertEq(vault.dayUsed(day), 0);
    }

    function test_release_revertsOnceCollected() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        _escrowCollect(paymentId);
        (,,, uint64 validBefore,,) = vault.payments(paymentId);
        vm.warp(validBefore);
        vm.expectRevert(IQuvaVault.NonceAlreadyUsed.selector);
        vault.release(paymentId);
    }

    function test_collect_failsAfterValidBefore() public {
        bytes32 paymentId = _authFirstEscrow(taskId, sellerA, 1e6);
        (,,, uint64 validBefore,,) = vault.payments(paymentId);
        vm.warp(validBefore);
        AuthCaptureEscrow.PaymentInfo memory info = _info(paymentId);
        vm.prank(operator);
        vm.expectRevert();
        escrow.authorize(info, info.maxAmount, address(collector), hex"01");
    }

    // ------------------------------------------------------------- checks

    function test_operatorNotRegistered_blocksWithCode7() public {
        // sellerA has been paid, so only the operator check can block.
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        assertTrue(paymentId != bytes32(0));
        vm.expectEmit(true, true, false, true, address(vault));
        emit IQuvaVault.PaymentBlocked(taskId, sellerA, 1e6, 7);
        Result memory r = _authEscrow(taskId, sellerA, 1e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.Blocked));
        assertEq(r.code, vault.OPERATOR_NOT_ALLOWED());
        assertEq(r.paymentId, bytes32(0));
    }

    function test_operatorCheckRunsAfterRuleChecks() public {
        Result memory r = _authEscrow(taskId, sellerA, 5e6); // above sellerA's quote, no operator set
        assertEq(r.code, vault.PRICE_ABOVE_QUOTE());
    }

    function test_escrowTerms_invalidRevert() public {
        vm.prank(owner);
        vault.setCaptureOperator(sellerA, operator);
        IQuvaVault.EscrowTerms memory t = _terms();

        t.operator = address(0);
        vm.expectRevert(IQuvaVault.InvalidEscrowTerms.selector);
        _authEscrow(taskId, sellerA, 1e6, t);

        t = _terms();
        t.authorizationExpiry = uint48(block.timestamp + 200); // before validBefore (now + 300)
        vm.expectRevert(IQuvaVault.InvalidEscrowTerms.selector);
        _authEscrow(taskId, sellerA, 1e6, t);

        t = _terms();
        t.authorizationExpiry = uint48(block.timestamp + 1 hours + 1);
        t.refundExpiry = t.authorizationExpiry;
        vm.expectRevert(IQuvaVault.InvalidEscrowTerms.selector);
        _authEscrow(taskId, sellerA, 1e6, t);

        t = _terms();
        t.refundExpiry = t.authorizationExpiry - 1;
        vm.expectRevert(IQuvaVault.InvalidEscrowTerms.selector);
        _authEscrow(taskId, sellerA, 1e6, t);
    }

    function test_escrowNotConfigured_reverts() public {
        QuvaVault plain = new QuvaVault(address(0), address(0));
        vm.expectRevert(IQuvaVault.EscrowNotConfigured.selector);
        plain.authorizeEscrow(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300, _terms());
    }

    function test_constructor_requiresBothOrNeither() public {
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        new QuvaVault(address(escrow), address(0));
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        new QuvaVault(address(0), address(collector));
    }

    function test_strangerCannotAuthorizeEscrow() public {
        vm.prank(stranger);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.authorizeEscrow(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300, _terms());
    }

    // ------------------------------------------------------- operator registry

    function test_setCaptureOperator_onlyOwner() public {
        vm.prank(agent);
        vm.expectRevert();
        vault.setCaptureOperator(sellerA, operator);

        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.CaptureOperatorSet(sellerA, operator);
        vm.prank(owner);
        vault.setCaptureOperator(sellerA, operator);
        assertEq(vault.captureOperator(sellerA), operator);

        vm.prank(owner);
        vault.setCaptureOperator(sellerA, address(0));
        assertEq(vault.captureOperator(sellerA), address(0));
    }

    function test_setCaptureOperator_rejectsZeroSeller() public {
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        vault.setCaptureOperator(address(0), operator);
    }
}
