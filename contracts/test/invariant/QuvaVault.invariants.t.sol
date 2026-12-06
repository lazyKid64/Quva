// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {BaseTest} from "../BaseTest.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";
import {Handler} from "./Handler.sol";

/// @notice The 12 invariants of SPEC section 4. Fuzzed with runs = 256, depth = 500 (foundry.toml).
contract QuvaVaultInvariants is StdInvariant, BaseTest {
    Handler internal handler;
    address internal outsider = makeAddr("outsider");

    function setUp() public override {
        super.setUp();
        address[4] memory sellers = [sellerA, sellerB, sellerC, outsider];
        string[4] memory origins = [ORIGIN_A, ORIGIN_B, ORIGIN_C, "https://outsider.example"];
        handler = new Handler(vault, usdc, owner, sellers, origins, operator);
        targetContract(address(handler));
        excludeSender(address(vault));
        excludeSender(address(usdc));
        _createTask();
        vm.startPrank(owner);
        for (uint256 i; i < 3; ++i) {
            vault.setCaptureOperator(sellers[i], operator);
        }
        vm.stopPrank();
        // Pay each listed seller once through the handler (request, approve, retry), so sellers are no longer
        // "new" and fuzzed honest attempts can be authorised without an approval round-trip.
        for (uint256 i; i < 3; ++i) {
            handler.authorize(1, i, 0.1e6, 1, 0, 300);
            handler.authorizeAfterApproval(i);
        }
        require(handler.paymentCount() == 3, "seeding failed");
    }

    /// 1. For every task: spent + reserved <= budget.
    function invariant_1_spentPlusReservedWithinBudget() public view {
        uint256 n = vault.taskCount();
        for (uint256 t = 1; t <= n; ++t) {
            (uint256 budget, uint256 spent, uint256 reserved,,) = _task(t);
            assertLe(spent + reserved, budget);
        }
    }

    /// 2. For every day: dayUsed[day] <= the dailyCap in force when each authorisation happened.
    function invariant_2_dayUsedWithinCapAtAuthorisation() public view {
        assertEq(handler.v2DayOverCap(), 0);
    }

    /// 3. balance + sum(Open payments whose nonce is already used) >= totalReserved.
    function invariant_3_balanceCoversReserved() public view {
        uint256 usedOpen;
        uint256 n = handler.paymentCount();
        for (uint256 i; i < n; ++i) {
            bytes32 paymentId = handler.paymentIds(i);
            (,, uint256 amount,,,) = vault.payments(paymentId);
            if (handler.usedButOpen(paymentId)) usedOpen += amount;
        }
        assertGe(usdc.balanceOf(address(vault)) + usedOpen, vault.totalReserved());
    }

    /// 4. A paymentId is authorised at most once; isValidSignature is never valid after validBefore or once
    ///    the payment is not Open.
    function invariant_4_singleAuthorisationAndSignatureWindow() public view {
        assertEq(handler.v4DoubleAuthorized(), 0);
        uint256 n = handler.paymentCount();
        for (uint256 i; i < n; ++i) {
            bytes32 paymentId = handler.paymentIds(i);
            if (vault.isValidSignature(handler.digestOf(paymentId), hex"01") == bytes4(0x1626ba7e)) {
                (,,, uint64 validBefore,, IQuvaVault.PaymentStatus status) = vault.payments(paymentId);
                assertEq(uint8(status), uint8(IQuvaVault.PaymentStatus.Open));
                assertLt(block.timestamp, validBefore);
            }
        }
    }

    /// 5. No Authorized payment goes to a seller that is disallowed in its task or globally blocked.
    function invariant_5_noPaymentToDisallowedSeller() public view {
        assertEq(handler.v5BadSeller(), 0);
    }

    /// 6. While frozen or the task is paused, no new Authorized outcome.
    function invariant_6_nothingAuthorisedWhileFrozenOrPaused() public view {
        assertEq(handler.v6WhileFrozenOrPaused(), 0);
    }

    /// 7. Only the owner changes rules. No agent call changes Config, Task limits, sellers, or agents.
    function invariant_7_onlyOwnerChangesRules() public view {
        assertEq(handler.v7AgentChangedRules(), 0);
    }

    /// 8. An Approval is Used at most once and never after expiresAt.
    function invariant_8_approvalUsedOnceAndInTime() public view {
        assertEq(handler.v8BadApprovalUse(), 0);
    }

    /// 9. No Authorized amount above maxPrice * (10_000 + tolBps) / 10_000.
    function invariant_9_noAmountAboveQuote() public view {
        assertEq(handler.v9AbovePrice(), 0);
    }

    /// 10. A loosened value never applies before its executeAfter.
    function invariant_10_noEarlyLoosening() public view {
        assertEq(handler.v10EarlyLoosen(), 0);
    }

    /// 11. Every digest with a non-zero approvedDigest entry is a USDC TransferWithAuthorization from the vault
    ///     to an allowed seller, or (auth-capture) a ReceiveWithAuthorization to the official collector for a
    ///     PaymentInfo with that seller as receiver, its registered operator and no fees.
    function invariant_11_approvedDigestsAreVaultTransfers() public view {
        assertEq(handler.v11BadDigest(), 0);
        uint256 n = handler.paymentCount();
        for (uint256 i; i < n; ++i) {
            bytes32 paymentId = handler.paymentIds(i);
            assertEq(vault.approvedDigest(handler.digestOf(paymentId)), paymentId);
        }
    }

    /// 12. USDC leaves the vault only via an approved authorisation or a withdrawal to owner(). Escrowed money
    ///     only goes to the PaymentInfo receiver or back to the vault.
    function invariant_12_outflowsOnlyAuthorisedOrToOwner() public view {
        assertEq(handler.v12UnexpectedOutflow(), 0);
        assertEq(
            usdc.balanceOf(address(vault)),
            handler.initialBalance() + handler.deposited() + handler.returnedFromEscrow() - handler.collected()
                - handler.withdrawn()
        );
        assertEq(usdc.balanceOf(owner), handler.withdrawn());
        assertEq(usdc.balanceOf(handler.thief()), 0);
    }
}
