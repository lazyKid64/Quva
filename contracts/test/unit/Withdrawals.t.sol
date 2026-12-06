// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract WithdrawalsTest is BaseTest {
    function test_deposit_pullsFromCaller() public {
        usdc.mint(stranger, 5e6);
        vm.startPrank(stranger);
        usdc.approve(address(vault), 5e6);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.Deposited(stranger, 5e6);
        vault.deposit(5e6);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(vault)), FUNDED + 5e6);
        assertEq(usdc.balanceOf(stranger), 0);
    }

    function test_deposit_revertsWithoutAllowance() public {
        usdc.mint(stranger, 5e6);
        vm.prank(stranger);
        vm.expectRevert();
        vault.deposit(5e6);
    }

    function test_withdraw_paysOwner() public {
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.Withdrawn(owner, 10e6);
        vm.prank(owner);
        vault.withdraw(10e6);
        assertEq(usdc.balanceOf(owner), 10e6);
        assertEq(usdc.balanceOf(address(vault)), FUNDED - 10e6);
    }

    function test_withdraw_neverTouchesReserved() public {
        uint256 taskId = _createTask();
        _authFirst(taskId, sellerA, 1e6);
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.InsufficientFreeBalance.selector);
        vault.withdraw(FUNDED);
        vm.prank(owner);
        vault.withdraw(FUNDED - 1e6);
        assertEq(usdc.balanceOf(address(vault)), 1e6);
    }

    function test_withdraw_onlyOwner() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.withdraw(1);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.withdrawAll();
    }

    function test_withdrawAll_freezesAndKeepsReserved() public {
        uint256 taskId = _createTask();
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);

        vm.expectEmit(false, false, false, false, address(vault));
        emit IQuvaVault.Frozen();
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.Withdrawn(owner, FUNDED - 1e6);
        vm.prank(owner);
        vault.withdrawAll();

        assertTrue(vault.frozen());
        assertEq(usdc.balanceOf(owner), FUNDED - 1e6);
        assertEq(usdc.balanceOf(address(vault)), 1e6);

        // The already-authorised payment can still be collected.
        _collect(paymentId);
        assertEq(usdc.balanceOf(sellerA), 1e6);
    }

    function test_withdrawAll_whenAlreadyFrozen() public {
        vm.startPrank(owner);
        vault.freeze();
        vault.withdrawAll();
        vm.stopPrank();
        assertEq(usdc.balanceOf(owner), FUNDED);
    }

    function test_withdraw_goesToNewOwnerAfterTransfer() public {
        vm.prank(owner);
        vault.transferOwnership(stranger);
        vm.prank(stranger);
        vault.acceptOwnership();
        vm.prank(stranger);
        vault.withdraw(1e6);
        assertEq(usdc.balanceOf(stranger), 1e6);
    }

    function test_freeBalanceIsZeroWhenReservedExceedsBalance() public {
        uint256 taskId = _createTask();
        bytes32 paymentId = _authFirst(taskId, sellerA, 1e6);
        vm.prank(owner);
        vault.withdraw(FUNDED - 1e6);
        _collect(paymentId); // balance 0, still reserved until settle
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.InsufficientFreeBalance.selector);
        vault.withdraw(1);
    }
}
