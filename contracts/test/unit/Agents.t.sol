// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract AgentsTest is BaseTest {
    uint256 internal taskId;
    address internal newKey = makeAddr("newKey");

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
    }

    function test_rotateAgent_replacesKeyKeepingLimits() public {
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.AgentRotated(AGENT_ID, agent, newKey);
        vm.prank(owner);
        vault.rotateAgent(AGENT_ID, newKey);
        assertEq(vault.agentKeyOf(AGENT_ID), newKey);

        vm.prank(agent);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300);

        vm.prank(newKey);
        (IQuvaVault.Outcome outcome,,,) =
            vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300);
        assertEq(uint8(outcome), uint8(IQuvaVault.Outcome.NeedsApproval));
    }

    function test_rotateAgent_reverts() public {
        vm.startPrank(owner);
        vm.expectRevert(IQuvaVault.UnknownAgent.selector);
        vault.rotateAgent(7, newKey);
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        vault.rotateAgent(AGENT_ID, address(0));
        vm.stopPrank();

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.rotateAgent(AGENT_ID, newKey);
    }

    function test_agentOfOtherTaskCannotAuthorize() public {
        address second = makeAddr("second");
        vm.prank(owner);
        uint256 changeId = vault.proposeChange(IQuvaVault.ChangeKey.ADD_AGENT, uint256(uint160(second)));
        vm.warp(block.timestamp + 600);
        vault.executeChange(changeId);

        vm.prank(second);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.authorize(taskId, sellerA, 1e6, _originHash(sellerA), RESOURCE, block.timestamp + 300);
    }

    function test_ownershipTwoStep() public {
        vm.prank(owner);
        vault.transferOwnership(stranger);
        assertEq(vault.owner(), owner);
        assertEq(vault.pendingOwner(), stranger);
        vm.prank(stranger);
        vault.acceptOwnership();
        assertEq(vault.owner(), stranger);
    }

    function test_renounceOwnershipDisabled() public {
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.RenounceDisabled.selector);
        vault.renounceOwnership();
        assertEq(vault.owner(), owner);
    }
}
