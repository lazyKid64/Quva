// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract BreakerTest is BaseTest {
    uint256 internal taskId;

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
    }

    function test_sameSellerThreeTimes_autoBlocksSellerOnly() public {
        _block(taskId, sellerA);
        _block(taskId, sellerA);
        vm.expectEmit(true, true, false, false, address(vault));
        emit IQuvaVault.SellerAutoBlocked(taskId, sellerA);
        _block(taskId, sellerA);

        assertFalse(vault.taskSeller(taskId, sellerA).allowed);
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused, "task keeps running");
        assertTrue(vault.taskSeller(taskId, sellerB).allowed);
    }

    function test_unknownSellerThreeTimes_doesNotPauseTask() public {
        _block(taskId, stranger);
        _block(taskId, stranger);
        _block(taskId, stranger);
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused);
    }

    function test_mixedSellers_autoPausesTask() public {
        _block(taskId, sellerA);
        _block(taskId, stranger);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.AutoPaused(taskId);
        _block(taskId, sellerA);

        (,,, bool paused,) = _task(taskId);
        assertTrue(paused);
        assertFalse(vault.frozen());
        assertTrue(vault.taskSeller(taskId, sellerA).allowed);
    }

    function test_blocksOutsideWindow_doNotFire() public {
        _block(taskId, sellerA);
        _block(taskId, stranger);
        vm.warp(block.timestamp + WINDOW + 1);
        _block(taskId, sellerA);
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused);
    }

    function test_atWindowEdge_fires() public {
        _block(taskId, sellerA);
        _block(taskId, stranger);
        vm.warp(block.timestamp + WINDOW);
        _block(taskId, sellerA);
        (,,, bool paused,) = _task(taskId);
        assertTrue(paused);
    }

    function test_bufferClearsAfterFiring() public {
        _block(taskId, sellerA);
        _block(taskId, sellerA);
        _block(taskId, sellerA); // fires: seller auto-blocked
        _block(taskId, sellerB);
        _block(taskId, stranger);
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused, "only two blocks since the last firing");
    }

    function test_twoTasksPausedWithinWindow_freezeVault() public {
        uint256 other = _createTask();
        _tripPause(taskId);
        vm.warp(block.timestamp + 100);
        _block(other, sellerA);
        _block(other, sellerB);
        vm.expectEmit(false, false, false, false, address(vault));
        emit IQuvaVault.VaultAutoFrozen();
        _block(other, stranger);
        assertTrue(vault.frozen());
    }

    function test_twoTasksPausedOutsideWindow_doNotFreeze() public {
        uint256 other = _createTask();
        _tripPause(taskId);
        vm.warp(block.timestamp + WINDOW + 1);
        _tripPause(other);
        assertFalse(vault.frozen());
    }

    function test_sameTaskPausedTwice_doesNotFreeze() public {
        _tripPause(taskId);
        vm.prank(owner);
        vault.unpauseTask(taskId);
        _tripPause(taskId);
        assertFalse(vault.frozen());
    }

    function test_blocksWhileFrozen_stillCount() public {
        vm.prank(owner);
        vault.freeze();
        _block(taskId, sellerA);
        _block(taskId, sellerB);
        _block(taskId, sellerC);
        (,,, bool paused,) = _task(taskId);
        assertTrue(paused);
    }

    // ------------------------------------------------- owner recovery

    function test_unpauseTask() public {
        _tripPause(taskId);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.TaskUnpaused(taskId);
        vm.prank(owner);
        vault.unpauseTask(taskId);
        (,,, bool paused,) = _task(taskId);
        assertFalse(paused);
    }

    function test_unpauseTask_unknownTask() public {
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.UnknownTask.selector);
        vault.unpauseTask(42);
    }

    function test_reallowTaskSeller() public {
        _block(taskId, sellerA);
        _block(taskId, sellerA);
        _block(taskId, sellerA);
        vm.expectEmit(true, true, false, false, address(vault));
        emit IQuvaVault.TaskSellerReallowed(taskId, sellerA);
        vm.prank(owner);
        vault.reallowTaskSeller(taskId, sellerA);
        assertTrue(vault.taskSeller(taskId, sellerA).allowed);
    }

    function test_reallowTaskSeller_onlyForAutoBlocked() public {
        vm.startPrank(owner);
        vm.expectRevert(IQuvaVault.SellerNotAutoBlocked.selector);
        vault.reallowTaskSeller(taskId, sellerA); // still allowed
        vm.expectRevert(IQuvaVault.SellerNotAutoBlocked.selector);
        vault.reallowTaskSeller(taskId, stranger); // never on the task
        vault.removeTaskSeller(taskId, sellerB);
        vm.expectRevert(IQuvaVault.SellerNotAutoBlocked.selector);
        vault.reallowTaskSeller(taskId, sellerB); // removed sellers cannot come back
        vm.stopPrank();
    }

    // ----------------------------------------------------------- helpers

    /// @dev A Blocked attempt: PRICE_ABOVE_QUOTE for listed sellers, PAYEE_NOT_ALLOWED otherwise.
    function _block(uint256 t, address seller) internal {
        Result memory r = _auth(t, seller, 50e6);
        assertEq(uint8(r.outcome), uint8(IQuvaVault.Outcome.Blocked));
    }

    function _tripPause(uint256 t) internal {
        _block(t, sellerA);
        _block(t, sellerB);
        _block(t, stranger);
        (,,, bool paused,) = _task(t);
        assertTrue(paused);
    }
}
