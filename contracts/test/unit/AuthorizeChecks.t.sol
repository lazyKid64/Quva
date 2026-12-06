// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract AuthorizeChecksTest is BaseTest {
    uint256 internal taskId;

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
    }

    // ------------------------------------------------------------ callers

    function test_revert_strangerCaller() public {
        vm.prank(stranger);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300);
    }

    function test_revert_ownerIsNotTheAgent() public {
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300);
    }

    function test_revert_nonexistentTask() public {
        vm.prank(agent);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.authorize(99, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300);
    }

    function test_revert_validBeforeNotInFuture() public {
        vm.prank(agent);
        vm.expectRevert(IQuvaVault.InvalidValidBefore.selector);
        vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp);
    }

    function test_revert_validBeforeTooFar() public {
        vm.prank(agent);
        vm.expectRevert(IQuvaVault.InvalidValidBefore.selector);
        vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 601);
    }

    function test_validBeforeAtMaximumIsAccepted() public {
        vm.prank(agent);
        (IQuvaVault.Outcome outcome,,,) =
            vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 600);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
    }

    // ----------------------------------------------------------- 1 FROZEN

    function test_code1_vaultFrozen() public {
        vm.prank(owner);
        vault.freeze();
        _expectBlocked(sellerA, 1e6, vault.FROZEN());
    }

    function test_code1_taskPaused() public {
        vm.prank(owner);
        vault.pauseTask(taskId);
        _expectBlocked(sellerA, 1e6, vault.FROZEN());
    }

    function test_code1_sellerDisallowedByBreaker() public {
        for (uint256 i; i < 3; ++i) {
            _auth(taskId, sellerA, 5e6); // PRICE_ABOVE_QUOTE x3, same seller
        }
        assertFalse(vault.taskSeller(taskId, sellerA).allowed);
        _expectBlocked(sellerA, 1e6, vault.FROZEN());
    }

    function test_code1_beforeCode2() public {
        vm.startPrank(owner);
        vault.freeze();
        vault.closeTask(taskId);
        vm.stopPrank();
        _expectBlocked(sellerA, 1e6, vault.FROZEN());
    }

    // ----------------------------------------------------- 2 TASK_INACTIVE

    function test_code2_closed() public {
        vm.prank(owner);
        vault.closeTask(taskId);
        _expectBlocked(sellerA, 1e6, vault.TASK_INACTIVE());
    }

    function test_code2_expired() public {
        vm.warp(block.timestamp + 2 hours);
        _expectBlocked(sellerA, 1e6, vault.TASK_INACTIVE());
    }

    function test_code2_beforeCode3() public {
        vm.prank(owner);
        vault.closeTask(taskId);
        _expectBlocked(stranger, 1e6, vault.TASK_INACTIVE());
    }

    // ------------------------------------------------- 3 PAYEE_NOT_ALLOWED

    function test_code3_sellerNotOnTask() public {
        _expectBlocked(stranger, 1e6, vault.PAYEE_NOT_ALLOWED());
    }

    function test_code3_originMismatch() public {
        vm.prank(agent);
        (IQuvaVault.Outcome outcome, uint8 code,,) =
            vault.authorize(taskId, sellerA, 1e6, keccak256(bytes(ORIGIN_B)), RESOURCE, block.timestamp + 300);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.Blocked));
        assertEq(code, vault.PAYEE_NOT_ALLOWED());
    }

    function test_code3_globallyBlocked() public {
        vm.prank(owner);
        vault.blockSeller(sellerA);
        _expectBlocked(sellerA, 1e6, vault.PAYEE_NOT_ALLOWED());
    }

    function test_code3_removedSeller() public {
        vm.prank(owner);
        vault.removeTaskSeller(taskId, sellerA);
        _expectBlocked(sellerA, 1e6, vault.PAYEE_NOT_ALLOWED());
    }

    function test_code3_beforeCode4() public {
        _expectBlocked(stranger, 1_000e6, vault.PAYEE_NOT_ALLOWED());
    }

    // ------------------------------------------------- 4 PRICE_ABOVE_QUOTE

    function test_code4_aboveTolerance() public {
        // maxPrice 1e6 with 10% tolerance allows up to 1.1e6.
        _expectBlocked(sellerA, 1.1e6 + 1, vault.PRICE_ABOVE_QUOTE());
    }

    function test_code4_atToleranceIsNotBlocked() public {
        Result memory r = _auth(taskId, sellerA, 1.1e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
    }

    function test_code4_hugeAmountDoesNotRevert() public {
        _expectBlocked(sellerA, type(uint256).max, vault.PRICE_ABOVE_QUOTE());
    }

    function test_code4_beforeCode5() public {
        _expectBlocked(sellerA, 20e6, vault.PRICE_ABOVE_QUOTE());
    }

    // ------------------------------------------------------- 5 OVER_BUDGET

    function test_code5_overTaskBudget() public {
        uint256 t = _bigTask(5e6);
        _authFirst(t, sellerA, 4e6);
        _expectBlockedOn(t, sellerA, 2e6, vault.OVER_BUDGET()); // 4 + 2 > 5
    }

    function test_code5_overFreeBalance() public {
        vm.prank(owner);
        vault.withdraw(FUNDED - 1e6);
        uint256 t = _bigTask(DAILY_CAP);
        _expectBlockedOn(t, sellerA, 2e6, vault.OVER_BUDGET());
    }

    function test_code5_reservedCountsAgainstFreeBalance() public {
        vm.prank(owner);
        vault.withdraw(FUNDED - 5e6); // 5e6 left
        uint256 t = _bigTask(DAILY_CAP);
        _authFirst(t, sellerA, 4e6); // reserves 4e6
        _expectBlockedOn(t, sellerA, 2e6, vault.OVER_BUDGET());
    }

    function test_code5_beforeCode6() public {
        uint256 t = _bigTask(5e6);
        _expectBlockedOn(t, sellerA, 6e6, vault.OVER_BUDGET());
    }

    // ---------------------------------------------------- 6 OVER_DAILY_CAP

    function test_code6_overDailyCap() public {
        usdc.mint(address(vault), 200e6);
        uint256 t1 = _bigTask(DAILY_CAP);
        uint256 t2 = _bigTask(DAILY_CAP);
        _authFirst(t1, sellerA, 60e6);
        _expectBlockedOn(t2, sellerA, 50e6, vault.OVER_DAILY_CAP());
    }

    function test_code6_resetsNextDay() public {
        usdc.mint(address(vault), 200e6);
        uint256 t1 = _bigTask(DAILY_CAP);
        _authFirst(t1, sellerA, 60e6);
        vm.warp(block.timestamp + 1 days);
        uint256 t2 = _bigTask(DAILY_CAP);
        _authFirst(t2, sellerA, 50e6);
    }

    // -------------------------------------------------------- 8 Authorized

    function test_authorized_reservesAndApprovesDigest() public {
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);

        assertEq(paymentId, keccak256(abi.encode(address(vault), taskId, uint256(1))));
        assertEq(vault.paymentCounter(), 1);
        (uint256 pTask, address pSeller, uint256 amount, uint64 validBefore, uint64 dayIndex,) =
            vault.payments(paymentId);
        assertEq(pTask, taskId);
        assertEq(pSeller, sellerA);
        assertEq(amount, 1e6);
        assertEq(validBefore, block.timestamp + 300);
        assertEq(dayIndex, block.timestamp / 1 days);

        bytes32 digest = _expectedDigest(sellerA, 1e6, validBefore, paymentId);
        assertEq(vault.approvedDigest(digest), paymentId);
        assertEq(vault.isValidSignature(digest, ""), bytes4(0x1626ba7e));

        (,, uint256 spent, uint256 reserved,,) = _taskFull(taskId);
        assertEq(spent, 0);
        assertEq(reserved, 1e6);
        assertEq(vault.totalReserved(), 1e6);
        assertEq(vault.dayUsed(block.timestamp / 1 days), 1e6);
        assertTrue(vault.seenSeller(sellerA));
    }

    function test_authorized_emitsEvent() public {
        _authFirst(taskId, sellerA, 1e6);
        bytes32 expectedId = keccak256(abi.encode(address(vault), taskId, uint256(2)));
        vm.expectEmit(true, true, true, true, address(vault));
        emit IQuvaVault.PaymentAuthorized(expectedId, taskId, sellerA, 1e6, RESOURCE, block.timestamp + 300);
        _auth(taskId, sellerA, 1e6);
    }

    function test_authorized_digestPaysOnlyThatSellerOnce() public {
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        _collect(paymentId);
        assertEq(usdc.balanceOf(sellerA), 1e6);
        assertEq(usdc.balanceOf(address(vault)), FUNDED - 1e6);
        _collectExpectRevert(paymentId);
    }

    function test_isValidSignature_rejectsUnknownDigest() public view {
        assertEq(vault.isValidSignature(keccak256("nope"), hex"01"), bytes4(0xffffffff));
    }

    function test_isValidSignature_invalidAtValidBefore() public {
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        (,,, uint64 validBefore,,) = vault.payments(paymentId);
        bytes32 digest = _expectedDigest(sellerA, 1e6, validBefore, paymentId);
        vm.warp(validBefore);
        assertEq(vault.isValidSignature(digest, hex"01"), bytes4(0xffffffff));
    }

    // ----------------------------------------------------------- helpers

    function _expectBlocked(address seller, uint256 amount, uint8 code) internal {
        _expectBlockedOn(taskId, seller, amount, code);
    }

    function _expectBlockedOn(uint256 t, address seller, uint256 amount, uint8 code) internal {
        vm.expectEmit(true, true, false, true, address(vault));
        emit IQuvaVault.PaymentBlocked(t, seller, amount, code);
        Result memory r = _auth(t, seller, amount);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.Blocked), "outcome");
        assertEq(r.code, code, "code");
        assertEq(r.paymentId, bytes32(0));
        assertEq(r.requestId, bytes32(0));
    }

    /// @dev Task whose seller A is priced high enough to reach the budget and cap checks.
    function _bigTask(uint256 budget) internal returns (uint256) {
        IQuvaVault.TaskParams memory p = _params();
        p.budget = budget;
        p.maxPrices[0] = DAILY_CAP;
        return _createTask(p);
    }

    function _taskFull(uint256 t)
        internal
        view
        returns (uint256 budget, uint256 expiry, uint256 spent, uint256 reserved, bool paused, bool closed)
    {
        (budget, spent, reserved, paused, closed) = _task(t);
        (,,,, uint64 e,,,,,,) = vault.tasks(t);
        expiry = e;
    }
}
