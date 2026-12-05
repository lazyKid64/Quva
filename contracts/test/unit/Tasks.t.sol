// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract TasksTest is BaseTest {
    function test_createTask_storesTaskAndSellers() public {
        IQuvaVault.TaskParams memory p = _params();
        vm.expectEmit(true, true, false, true, address(vault));
        emit IQuvaVault.TaskCreated(1, p.name, AGENT_ID, BUDGET, p.expiry, THRESHOLD, MAX_PER_MINUTE);
        vm.expectEmit(true, true, false, true, address(vault));
        emit IQuvaVault.TaskSellerAdded(1, sellerA, keccak256(bytes(ORIGIN_A)), ORIGIN_A, PRICE_A, TOL);
        uint256 taskId = _createTask(p);

        assertEq(taskId, 1);
        assertEq(vault.taskCount(), 1);
        (uint256 agentId, uint256 budget,,, uint64 expiry, uint256 threshold, uint256 mpm,,,,) = vault.tasks(taskId);
        assertEq(agentId, AGENT_ID);
        assertEq(budget, BUDGET);
        assertEq(expiry, p.expiry);
        assertEq(threshold, THRESHOLD);
        assertEq(mpm, MAX_PER_MINUTE);

        IQuvaVault.TaskSeller memory ts = vault.taskSeller(taskId, sellerB);
        assertTrue(ts.allowed);
        assertEq(ts.originHash, keccak256(bytes(ORIGIN_B)));
        assertEq(ts.maxPrice, PRICE_B);
        assertEq(ts.tolBps, TOL);
        assertFalse(vault.taskSeller(taskId, stranger).allowed);
    }

    function test_createTask_onlyOwner() public {
        IQuvaVault.TaskParams memory p = _params();
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.createTask(p);
    }

    function test_createTask_rejectsUnknownAgent() public {
        IQuvaVault.TaskParams memory p = _params();
        p.agentId = 2;
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.UnknownAgent.selector);
        vault.createTask(p);
    }

    function test_createTask_rejectsAboveGlobalLimits() public {
        IQuvaVault.TaskParams memory p = _params();
        p.budget = DAILY_CAP + 1;
        _expectCreateRevert(p, IQuvaVault.AboveGlobalLimit.selector);

        p = _params();
        p.approvalThreshold = THRESHOLD + 1;
        _expectCreateRevert(p, IQuvaVault.AboveGlobalLimit.selector);

        p = _params();
        p.maxPerMinute = MAX_PER_MINUTE + 1;
        _expectCreateRevert(p, IQuvaVault.AboveGlobalLimit.selector);
    }

    function test_createTask_rejectsBadParams() public {
        IQuvaVault.TaskParams memory p = _params();
        p.expiry = uint64(block.timestamp);
        _expectCreateRevert(p, IQuvaVault.InvalidTaskParams.selector);

        p = _params();
        p.maxPrices = new uint256[](2);
        _expectCreateRevert(p, IQuvaVault.InvalidTaskParams.selector);

        p = _params();
        p.originHashes = new bytes32[](1);
        _expectCreateRevert(p, IQuvaVault.InvalidTaskParams.selector);

        p = _params();
        p.origins = new string[](4);
        _expectCreateRevert(p, IQuvaVault.InvalidTaskParams.selector);

        p = _params();
        p.tolBps = new uint16[](0);
        _expectCreateRevert(p, IQuvaVault.InvalidTaskParams.selector);
    }

    function test_createTask_rejectsBadSellers() public {
        IQuvaVault.TaskParams memory p = _params();
        p.sellers[1] = address(0);
        _expectCreateRevert(p, IQuvaVault.InvalidAddress.selector);

        p = _params();
        p.originHashes[0] = keccak256("https://other.example");
        _expectCreateRevert(p, IQuvaVault.OriginHashMismatch.selector);

        p = _params();
        p.origins[2] = "";
        p.originHashes[2] = bytes32(0);
        _expectCreateRevert(p, IQuvaVault.OriginHashMismatch.selector);

        p = _params();
        p.sellers[2] = sellerA;
        p.origins[2] = ORIGIN_A;
        p.originHashes[2] = keccak256(bytes(ORIGIN_A));
        _expectCreateRevert(p, IQuvaVault.DuplicateSeller.selector);
    }

    function test_createTask_ids_increment() public {
        assertEq(_createTask(), 1);
        assertEq(_createTask(), 2);
    }

    function _expectCreateRevert(IQuvaVault.TaskParams memory p, bytes4 selector) internal {
        vm.prank(owner);
        vm.expectRevert(selector);
        vault.createTask(p);
    }
}
