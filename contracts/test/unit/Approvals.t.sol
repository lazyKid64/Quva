// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract ApprovalsTest is BaseTest {
    uint256 internal taskId;

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
    }

    // ------------------------------------------------------ escalation bits

    function test_bit2_newSeller() public {
        bytes32 expectedId = keccak256(abi.encode(address(vault), "approval", taskId, uint256(1)));
        vm.expectEmit(true, true, true, true, address(vault));
        emit IQuvaVault.ApprovalRequested(
            expectedId, taskId, sellerA, 1e6, RESOURCE, 2, uint64(block.timestamp + 300)
        );
        Result memory r = _auth(taskId, sellerA, 1e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        assertEq(r.code, 2);
        assertEq(r.requestId, expectedId);
        assertEq(r.paymentId, bytes32(0));

        (uint256 aTask, address aSeller, uint256 maxAmount, bytes32 resourceHash, uint64 expiresAt,
            IQuvaVault.ApprovalStatus status) = vault.approvals(r.requestId);
        assertEq(aTask, taskId);
        assertEq(aSeller, sellerA);
        assertEq(maxAmount, 1e6);
        assertEq(resourceHash, RESOURCE);
        assertEq(expiresAt, block.timestamp + 300);
        assertEq(uint8(status), uint8(IQuvaVault.ApprovalStatus.Pending));

        // Nothing is reserved and nothing counts toward the day.
        assertEq(vault.totalReserved(), 0);
        assertEq(vault.dayUsed(block.timestamp / 1 days), 0);
    }

    function test_bit1_overThreshold() public {
        _authFirst(taskId, sellerB, 1e6);
        Result memory r = _auth(taskId, sellerB, 2.5e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        assertEq(r.code, 1);
    }

    function test_requestIdNeverEqualsPaymentId() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.prank(owner);
        vault.approve(r.requestId);
        Result memory paid = _auth(taskId, sellerA, 1e6);
        assertTrue(paid.paymentId != r.requestId);
    }

    function test_bits1and2() public {
        assertEq(_auth(taskId, sellerB, 2.5e6).code, 3);
    }

    function test_atThresholdIsNotEscalated() public {
        _authFirst(taskId, sellerB, 1e6);
        assertEq(uint8(_auth(taskId, sellerB, THRESHOLD).outcome), uint8(IQuvaVault.Outcome.Authorized));
    }

    function test_bit4_tooFast() public {
        uint256 t = _taskWithRate(2);
        _authFirst(t, sellerA, 1e6);
        assertEq(uint8(_auth(t, sellerA, 1e6).outcome), uint8(IQuvaVault.Outcome.Authorized));
        Result memory r = _auth(t, sellerA, 1e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        assertEq(r.code, 4);

        // A new 60 s window starts afresh.
        vm.warp(block.timestamp + 60);
        assertEq(uint8(_auth(t, sellerA, 1e6).outcome), uint8(IQuvaVault.Outcome.Authorized));
    }

    function test_bits1and2and4_zeroRate() public {
        uint256 t = _taskWithRate(0);
        assertEq(_auth(t, sellerB, 2.5e6).code, 7);
    }

    // ------------------------------------------------------------- dedupe

    function test_identicalPendingIsReused() public {
        Result memory first = _auth(taskId, sellerA, 1e6);
        vm.expectEmit(true, true, true, true, address(vault));
        emit IQuvaVault.ApprovalRequested(
            first.requestId, taskId, sellerA, 1e6, RESOURCE, 2, uint64(block.timestamp + 300)
        );
        Result memory second = _auth(taskId, sellerA, 1e6);
        assertEq(second.requestId, first.requestId);
        assertEq(vault.approvalCounter(), 1);
    }

    function test_differentAmountCreatesNewRequest() public {
        Result memory first = _auth(taskId, sellerA, 1e6);
        Result memory second = _auth(taskId, sellerA, 0.5e6);
        assertTrue(second.requestId != first.requestId);
        assertEq(vault.approvalCounter(), 2);
    }

    function test_expiredPendingCreatesNewRequest() public {
        Result memory first = _auth(taskId, sellerA, 1e6);
        vm.warp(block.timestamp + 300);
        Result memory second = _auth(taskId, sellerA, 1e6);
        assertTrue(second.requestId != first.requestId);
    }

    // ------------------------------------------------------ grant consumed

    function test_grantIsUsedOnce() public {
        Result memory r = _auth(taskId, sellerB, 2.5e6);
        vm.prank(owner);
        vault.approve(r.requestId);

        Result memory paid = _auth(taskId, sellerB, 2.5e6);
        assertEq(uint8(paid.outcome), uint8(IQuvaVault.Outcome.Authorized));
        (,,,,, IQuvaVault.ApprovalStatus status) = vault.approvals(r.requestId);
        assertEq(uint8(status), uint8(IQuvaVault.ApprovalStatus.Used));

        // Same request again: still over threshold, so a fresh approval is needed.
        Result memory again = _auth(taskId, sellerB, 2.5e6);
        assertEq(uint8(again.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        assertEq(again.code, 1);
        assertTrue(again.requestId != r.requestId);
    }

    function test_grantCoversLowerAmount() public {
        Result memory r = _auth(taskId, sellerB, 2.5e6);
        vm.prank(owner);
        vault.approve(r.requestId);
        assertEq(uint8(_auth(taskId, sellerB, 2e6).outcome), uint8(IQuvaVault.Outcome.Authorized));
    }

    function test_grantDoesNotCoverHigherAmount() public {
        Result memory r = _auth(taskId, sellerB, 2e6);
        vm.prank(owner);
        vault.approve(r.requestId);
        Result memory higher = _auth(taskId, sellerB, 2.5e6);
        assertEq(uint8(higher.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
    }

    function test_grantDoesNotCoverOtherResource() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.prank(owner);
        vault.approve(r.requestId);
        Result memory other = _auth(taskId, sellerA, 1e6, keccak256("GET https://a.example/other"));
        assertEq(uint8(other.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
    }

    function test_grantExpires() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.prank(owner);
        vault.approve(r.requestId);
        vm.warp(block.timestamp + 300);
        Result memory late = _auth(taskId, sellerA, 1e6);
        assertEq(uint8(late.outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
        (,,,,, IQuvaVault.ApprovalStatus status) = vault.approvals(r.requestId);
        assertEq(uint8(status), uint8(IQuvaVault.ApprovalStatus.Granted));
    }

    function test_grantDoesNotSkipBlockingChecks() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.startPrank(owner);
        vault.approve(r.requestId);
        vault.freeze();
        vm.stopPrank();
        assertEq(uint8(_auth(taskId, sellerA, 1e6).outcome), uint8(IQuvaVault.Outcome.Blocked));
    }

    // ------------------------------------------------------ approve / reject

    function test_approve_emitsAndGrants() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.ApprovalGranted(r.requestId);
        vm.prank(owner);
        vault.approve(r.requestId);
    }

    function test_approve_revertsWhenNotPending() public {
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.ApprovalNotPending.selector);
        vault.approve(keccak256("missing"));

        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.startPrank(owner);
        vault.approve(r.requestId);
        vm.expectRevert(IQuvaVault.ApprovalNotPending.selector);
        vault.approve(r.requestId);
        vm.stopPrank();
    }

    function test_approve_revertsWhenExpired() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.warp(block.timestamp + 300);
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.ApprovalExpired.selector);
        vault.approve(r.requestId);
    }

    function test_approveAndReject_onlyOwner() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.startPrank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.approve(r.requestId);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.reject(r.requestId);
        vm.stopPrank();
    }

    function test_reject() public {
        Result memory r = _auth(taskId, sellerA, 1e6);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.ApprovalRejected(r.requestId);
        vm.prank(owner);
        vault.reject(r.requestId);
        (,,,,, IQuvaVault.ApprovalStatus status) = vault.approvals(r.requestId);
        assertEq(uint8(status), uint8(IQuvaVault.ApprovalStatus.Rejected));

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.ApprovalNotPending.selector);
        vault.reject(r.requestId);

        // Asking again opens a new request.
        assertTrue(_auth(taskId, sellerA, 1e6).requestId != r.requestId);
    }

    function test_needsApprovalDoesNotTripBreaker() public {
        for (uint256 i; i < 5; ++i) {
            _auth(taskId, sellerA, 1e6);
        }
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused);
        assertTrue(vault.taskSeller(taskId, sellerA).allowed);
    }

    function _taskWithRate(uint256 rate) internal returns (uint256) {
        IQuvaVault.TaskParams memory p = _params();
        p.maxPerMinute = rate;
        return _createTask(p);
    }
}
