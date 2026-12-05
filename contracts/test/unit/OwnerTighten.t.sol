// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract OwnerTightenTest is BaseTest {
    uint256 internal taskId;

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
    }

    // ------------------------------------------------------ freeze

    function test_freezeAndUnfreeze() public {
        vm.expectEmit(false, false, false, false, address(vault));
        emit IQuvaVault.Frozen();
        vm.prank(owner);
        vault.freeze();
        assertTrue(vault.frozen());

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.freeze();

        vm.expectEmit(false, false, false, false, address(vault));
        emit IQuvaVault.Unfrozen();
        vm.prank(owner);
        vault.unfreeze();
        assertFalse(vault.frozen());
    }

    // ------------------------------------------------------ tasks

    function test_pauseTask() public {
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.TaskPaused(taskId);
        vm.prank(owner);
        vault.pauseTask(taskId);
        (,,, bool paused,) = _task(taskId);
        assertTrue(paused);

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.pauseTask(taskId);
    }

    function test_closeTask() public {
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.TaskClosed(taskId);
        vm.prank(owner);
        vault.closeTask(taskId);
        (,,,, bool closed) = _task(taskId);
        assertTrue(closed);

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.closeTask(taskId);
    }

    function test_taskFunctions_unknownTask() public {
        vm.startPrank(owner);
        vm.expectRevert(IQuvaVault.UnknownTask.selector);
        vault.pauseTask(9);
        vm.expectRevert(IQuvaVault.UnknownTask.selector);
        vault.closeTask(9);
        vm.expectRevert(IQuvaVault.UnknownTask.selector);
        vault.lowerTask(9, 0, 0, 0);
        vm.stopPrank();
    }

    function test_lowerTask() public {
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.TaskLowered(taskId, 5e6, 1e6, 3);
        vm.prank(owner);
        vault.lowerTask(taskId, 5e6, 1e6, 3);
        (uint256 budget,,,,) = _task(taskId);
        assertEq(budget, 5e6);
        (,,,, , uint256 threshold, uint256 mpm,,,,) = vault.tasks(taskId);
        assertEq(threshold, 1e6);
        assertEq(mpm, 3);
    }

    function test_lowerTask_oneValueIsEnough() public {
        vm.prank(owner);
        vault.lowerTask(taskId, BUDGET, THRESHOLD, MAX_PER_MINUTE - 1);
    }

    function test_lowerTask_revertsOnLoosenOrNoChange() public {
        vm.startPrank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.lowerTask(taskId, BUDGET + 1, THRESHOLD, MAX_PER_MINUTE);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.lowerTask(taskId, 1e6, THRESHOLD + 1, MAX_PER_MINUTE);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.lowerTask(taskId, 1e6, THRESHOLD, MAX_PER_MINUTE + 1);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.lowerTask(taskId, BUDGET, THRESHOLD, MAX_PER_MINUTE);
        vm.stopPrank();
    }

    function test_lowerTask_cannotGoBelowCommitted() public {
        _authFirst(taskId, sellerA, 1e6);
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.BudgetBelowCommitted.selector);
        vault.lowerTask(taskId, 1e6 - 1, THRESHOLD, MAX_PER_MINUTE);
        vm.prank(owner);
        vault.lowerTask(taskId, 1e6, THRESHOLD, MAX_PER_MINUTE);
    }

    // ------------------------------------------------------ task sellers

    function test_removeTaskSeller() public {
        vm.expectEmit(true, true, false, false, address(vault));
        emit IQuvaVault.TaskSellerRemoved(taskId, sellerA);
        vm.prank(owner);
        vault.removeTaskSeller(taskId, sellerA);
        IQuvaVault.TaskSeller memory ts = vault.taskSeller(taskId, sellerA);
        assertFalse(ts.allowed);
        assertEq(ts.originHash, bytes32(0));

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.SellerNotOnTask.selector);
        vault.removeTaskSeller(taskId, sellerA);
    }

    function test_lowerTaskSellerPrice() public {
        vm.expectEmit(true, true, false, true, address(vault));
        emit IQuvaVault.TaskSellerPriceLowered(taskId, sellerA, 0.5e6);
        vm.prank(owner);
        vault.lowerTaskSellerPrice(taskId, sellerA, 0.5e6);
        assertEq(vault.taskSeller(taskId, sellerA).maxPrice, 0.5e6);

        vm.startPrank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.lowerTaskSellerPrice(taskId, sellerA, 0.5e6);
        vm.expectRevert(IQuvaVault.SellerNotOnTask.selector);
        vault.lowerTaskSellerPrice(taskId, stranger, 1);
        vm.stopPrank();
    }

    // ------------------------------------------------------ global

    function test_setDailyCapLower() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit IQuvaVault.RuleTightened(IQuvaVault.ChangeKey.DAILY_CAP, 50e6);
        vm.prank(owner);
        vault.setDailyCapLower(50e6);
        (uint256 cap,,,,) = vault.config();
        assertEq(cap, 50e6);

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.setDailyCapLower(50e6);
    }

    function test_setDefaultThresholdLower() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit IQuvaVault.RuleTightened(IQuvaVault.ChangeKey.DEFAULT_THRESHOLD, 1e6);
        vm.prank(owner);
        vault.setDefaultThresholdLower(1e6);
        (, uint256 threshold,,,) = vault.config();
        assertEq(threshold, 1e6);

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.setDefaultThresholdLower(2e6);
    }

    function test_setDefaultMaxPerMinuteLower() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit IQuvaVault.RuleTightened(IQuvaVault.ChangeKey.DEFAULT_MAX_PER_MINUTE, 5);
        vm.prank(owner);
        vault.setDefaultMaxPerMinuteLower(5);
        (,, uint256 mpm,,) = vault.config();
        assertEq(mpm, 5);

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.setDefaultMaxPerMinuteLower(6);
    }

    function test_blockSeller() public {
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.SellerBlocked(sellerA);
        vm.prank(owner);
        vault.blockSeller(sellerA);
        assertTrue(vault.blocked(sellerA));

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.LoosensRule.selector);
        vault.blockSeller(sellerA);
    }

    function test_tightenFunctions_onlyOwner() public {
        bytes memory unauthorized = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent);
        vm.startPrank(agent);
        vm.expectRevert(unauthorized);
        vault.freeze();
        vm.expectRevert(unauthorized);
        vault.unfreeze();
        vm.expectRevert(unauthorized);
        vault.pauseTask(taskId);
        vm.expectRevert(unauthorized);
        vault.unpauseTask(taskId);
        vm.expectRevert(unauthorized);
        vault.closeTask(taskId);
        vm.expectRevert(unauthorized);
        vault.lowerTask(taskId, 1, 1, 1);
        vm.expectRevert(unauthorized);
        vault.removeTaskSeller(taskId, sellerA);
        vm.expectRevert(unauthorized);
        vault.lowerTaskSellerPrice(taskId, sellerA, 1);
        vm.expectRevert(unauthorized);
        vault.reallowTaskSeller(taskId, sellerA);
        vm.expectRevert(unauthorized);
        vault.setDailyCapLower(1);
        vm.expectRevert(unauthorized);
        vault.setDefaultThresholdLower(1);
        vm.expectRevert(unauthorized);
        vault.setDefaultMaxPerMinuteLower(1);
        vm.expectRevert(unauthorized);
        vault.blockSeller(sellerA);
        vm.stopPrank();
    }
}
