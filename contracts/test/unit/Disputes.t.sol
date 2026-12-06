// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract DisputesTest is BaseTest {
    uint256 internal taskId;
    bytes32 internal paymentId;
    bytes32 internal constant EVIDENCE = keccak256("seller returned an empty body");

    function setUp() public override {
        super.setUp();
        taskId = _createTask();
        paymentId = _authFirst(taskId, sellerA, 1e6);
        _collect(paymentId);
    }

    function test_flagDispute_recordsOnly() public {
        uint256 vaultBalance = usdc.balanceOf(address(vault));
        vm.expectEmit(true, false, false, true, address(vault));
        emit IQuvaVault.DisputeFlagged(paymentId, EVIDENCE);
        vm.prank(agent);
        vault.flagDispute(paymentId, EVIDENCE);

        assertTrue(vault.flagged(paymentId));
        assertEq(vault.confirmedDisputes(sellerA), 0, "flags never change scores");
        assertEq(usdc.balanceOf(address(vault)), vaultBalance, "flags never move money");
    }

    function test_flagDispute_onlyTheTaskAgent() public {
        vm.prank(stranger);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.flagDispute(paymentId, EVIDENCE);
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.NotTaskAgent.selector);
        vault.flagDispute(paymentId, EVIDENCE);
    }

    function test_flagDispute_unknownPayment() public {
        vm.prank(agent);
        vm.expectRevert(IQuvaVault.UnknownPayment.selector);
        vault.flagDispute(keccak256("nope"), EVIDENCE);
    }

    function test_confirmDispute() public {
        vm.prank(agent);
        vault.flagDispute(paymentId, EVIDENCE);
        vm.expectEmit(true, true, false, false, address(vault));
        emit IQuvaVault.DisputeConfirmed(paymentId, sellerA);
        vm.prank(owner);
        vault.confirmDispute(paymentId);
        assertEq(vault.confirmedDisputes(sellerA), 1);

        vm.prank(owner);
        vm.expectRevert(IQuvaVault.DisputeAlreadyConfirmed.selector);
        vault.confirmDispute(paymentId);
    }

    function test_confirmDispute_needsFlag() public {
        vm.prank(owner);
        vm.expectRevert(IQuvaVault.DisputeNotFlagged.selector);
        vault.confirmDispute(paymentId);
    }

    function test_confirmDispute_onlyOwner() public {
        vm.prank(agent);
        vault.flagDispute(paymentId, EVIDENCE);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        vault.confirmDispute(paymentId);
    }
}
