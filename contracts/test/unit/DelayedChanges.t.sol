// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract DelayedChangesTest is BaseTest {
    function test_propose_storesAndEmits() public {
        uint64 executeAfter = uint64(block.timestamp + 600);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.ChangeProposed(1, IQuvaVault.ChangeKey.DAILY_CAP, 200e6, executeAfter);
        uint256 changeId = _propose(IQuvaVault.ChangeKey.DAILY_CAP, 200e6);
        assertEq(changeId, 1);
        assertEq(vault.changeCount(), 1);
        (IQuvaVault.ChangeKey key, uint256 value, uint64 after_, IQuvaVault.ChangeStatus status) =
            vault.changes(changeId);
        assertEq(uint8(key), uint8(IQuvaVault.ChangeKey.DAILY_CAP));
        assertEq(value, 200e6);
        assertEq(after_, executeAfter);
        assertEq(uint8(status), uint8(IQuvaVault.ChangeStatus.Pending));
    }

    function test_execute_revertsBeforeDelay() public {
        uint256 changeId = _propose(IQuvaVault.ChangeKey.DAILY_CAP, 200e6);
        vm.warp(block.timestamp + 599);
        vm.expectRevert(IQuvaVault.ChangeNotDue.selector);
        vault.executeChange(changeId);
    }

    function test_execute_dailyCap_byAnyone() public {
        uint256 changeId = _propose(IQuvaVault.ChangeKey.DAILY_CAP, 200e6);
        vm.warp(block.timestamp + 600);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.ChangeExecuted(changeId);
        vm.prank(stranger);
        vault.executeChange(changeId);
        (uint256 cap,,,,) = vault.config();
        assertEq(cap, 200e6);
        (,,, IQuvaVault.ChangeStatus status) = vault.changes(changeId);
        assertEq(uint8(status), uint8(IQuvaVault.ChangeStatus.Done));

        vm.expectRevert(IQuvaVault.ChangeNotPending.selector);
        vault.executeChange(changeId);
    }

    function test_execute_defaultThresholdAndRate() public {
        uint256 c1 = _propose(IQuvaVault.ChangeKey.DEFAULT_THRESHOLD, 5e6);
        uint256 c2 = _propose(IQuvaVault.ChangeKey.DEFAULT_MAX_PER_MINUTE, 20);
        vm.warp(block.timestamp + 600);
        vault.executeChange(c1);
        vault.executeChange(c2);
        (, uint256 threshold, uint256 mpm,,) = vault.config();
        assertEq(threshold, 5e6);
        assertEq(mpm, 20);
    }

    function test_execute_unblockSeller() public {
        vm.prank(owner);
        vault.blockSeller(sellerA);
        uint256 changeId = _propose(IQuvaVault.ChangeKey.UNBLOCK_SELLER, uint256(uint160(sellerA)));
        assertTrue(vault.blocked(sellerA), "not before the delay");
        vm.warp(block.timestamp + 600);
        vault.executeChange(changeId);
        assertFalse(vault.blocked(sellerA));
    }

    function test_execute_addAgent() public {
        address second = makeAddr("second");
        uint256 changeId = _propose(IQuvaVault.ChangeKey.ADD_AGENT, uint256(uint160(second)));
        vm.warp(block.timestamp + 600);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.AgentAdded(2, second);
        vault.executeChange(changeId);
        assertEq(vault.agentCount(), 2);
        assertEq(vault.agentKeyOf(2), second);
    }

    function test_propose_rejectsBadAddressValues() public {
        vm.startPrank(owner);
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        vault.proposeChange(IQuvaVault.ChangeKey.ADD_AGENT, 0);
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        vault.proposeChange(IQuvaVault.ChangeKey.UNBLOCK_SELLER, uint256(type(uint160).max) + 1);
        vm.stopPrank();
    }

    function test_cancel() public {
        uint256 changeId = _propose(IQuvaVault.ChangeKey.DAILY_CAP, 200e6);
        vm.expectEmit(true, false, false, false, address(vault));
        emit IQuvaVault.ChangeCancelled(changeId);
        vm.prank(owner);
        vault.cancelChange(changeId);
        vm.warp(block.timestamp + 600);
        vm.expectRevert(IQuvaVault.ChangeNotPending.selector);
        vault.executeChange(changeId);
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.ChangeNotPending.selector);
        vault.cancelChange(changeId);
    }

    function test_proposeAndCancel_onlyOwner() public {
        uint256 changeId = _propose(IQuvaVault.ChangeKey.DAILY_CAP, 200e6);
        bytes memory unauthorized = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent);
        vm.startPrank(agent);
        vm.expectRevert(unauthorized);
        vault.proposeChange(IQuvaVault.ChangeKey.DAILY_CAP, 1_000e6);
        vm.expectRevert(unauthorized);
        vault.cancelChange(changeId);
        vm.stopPrank();
    }

    function _propose(IQuvaVault.ChangeKey key, uint256 value) internal returns (uint256 changeId) {
        vm.prank(owner);
        changeId = vault.proposeChange(key, value);
    }
}
