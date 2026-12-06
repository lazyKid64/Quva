# Security results

Real numbers from runs on 2026-12-05 (Foundry 1.10.1, solc 0.8.28, Slither 0.11.6), after pay on delivery (Prompt 14). Nothing here is estimated.

## Tests

`forge test` (with `BASE_SEPOLIA_RPC` set, so the fork test ran):

- **176 tests passed, 0 failed, 0 skipped**, across 15 suites.
- Unit: 157 tests in 12 files (tasks, authorize checks, approvals, breaker, settle and release, owner tighten, delayed changes, agents, withdrawals, disputes, factory, auth-capture). The auth-capture tests run against the real commerce-payments `AuthCaptureEscrow` and `ERC3009PaymentCollector` source.
- Attacks: 16 of 16 passed, including a redirected escrow receiver, a wrong operator, fee injection and an over-long hold.
- Fork (`test/fork/Settlement.t.sol`, Base Sepolia): 2 passed. One settles `exact` through the real USDC; one escrows, partly captures and reclaims through the deployed v1.1 escrow and collector.
- Invariants: 1 suite (Forge reports the 12 `invariant_` functions as one test in the total).

## Invariants

All 12 invariants from SPEC section 4 passed, with 11 and 12 extended to auth-capture (`test/invariant/QuvaVault.invariants.t.sol`):

| | Invariant function |
|---|---|
| 1 | `invariant_1_spentPlusReservedWithinBudget` |
| 2 | `invariant_2_dayUsedWithinCapAtAuthorisation` |
| 3 | `invariant_3_balanceCoversReserved` |
| 4 | `invariant_4_singleAuthorisationAndSignatureWindow` |
| 5 | `invariant_5_noPaymentToDisallowedSeller` |
| 6 | `invariant_6_nothingAuthorisedWhileFrozenOrPaused` |
| 7 | `invariant_7_onlyOwnerChangesRules` |
| 8 | `invariant_8_approvalUsedOnceAndInTime` |
| 9 | `invariant_9_noAmountAboveQuote` |
| 10 | `invariant_10_noEarlyLoosening` |
| 11 | `invariant_11_approvedDigestsAreVaultTransfers` |
| 12 | `invariant_12_outflowsOnlyAuthorisedOrToOwner` |

- **Runs: 256. Depth: 500. Calls: 128,000, 0 reverts.** The earlier 3,695 `rotateAgent` reverts were a handler bug (reading `agentCount()` used up the owner prank), now fixed.
- Pay on delivery in the handler: authorise into escrow, operator pulls (sometimes less than the maximum), captures, voids, the vault reclaims, and a hostile operator tries to pull with a changed receiver, operator, fee, amount or deadline. Invariant 11 checks every approved digest is either an `exact` transfer to an allowed seller or a `ReceiveWithAuthorization` to the official collector for the PaymentInfo the vault built; invariant 12 counts escrow returns as inflows.
- The handler calls every agent, owner and anyone function with bounded inputs and moves time 1 to 120 s per warp.
- Limitation: the breaker, freezes and approvals that the handler triggers often stop new payments for the rest of a run. setUp seeds three paid sellers, and the handler biases toward honest payments, but some runs still authorize only a few new payments. The unit and attack tests cover those paths directly.

## Coverage

`forge coverage --report summary --no-match-path "test/fork/*"`:

| File | Lines | Statements | Branches | Functions |
|---|---|---|---|---|
| `src/QuvaVault.sol` | 100.00% (363/363) | 99.79% (481/482) | 98.97% (96/97) | 100.00% (52/52) |
| `src/QuvaVaultFactory.sol` | 100.00% (9/9) | 100.00% (11/11) | 100.00% (1/1) | 100.00% (2/2) |

## Slither

`slither . --filter-paths "lib/|test/|script/|spike/"` in `contracts/`:

| Severity | Count | Detail |
|---|---|---|
| High | 0 | |
| Medium | 5 | 1 `incorrect-equality` in `_runBreaker`: `b[0].timestamp == 0` checks for an empty ring-buffer slot, not a balance. False positive. 3 `unused-return` in `reclaim` and `_collected`: each reads only the `paymentState` fields it needs, on purpose. 1 `reentrancy-no-eth` in `reclaim`: status is written after `escrow.reclaim`; `reclaim` is `nonReentrant`, and the escrow is the immutable official contract, which only sends USDC back to the vault. Reviewed, not exploitable. |
| Low | 16 | 14 `timestamp` (expiry, approval, breaker and capture windows use `block.timestamp` by design); 1 `reentrancy-benign` in `reclaim` (same call as above); 1 `reentrancy-events` in the factory (event after the `initialize` call on its own fresh clone). |
| Informational | 3 | `naming-convention` |

CI (`.github/workflows/contracts.yml`) fails on any high-severity finding.

## Contract change found by the tests

- `requestId` is now `keccak256(abi.encode(address(this), "approval", taskId, ++approvalCounter))`. Before, the first approval's `requestId` equalled the first payment's `paymentId` (same encoding, both counters at 1). A regression test (`test_requestIdNeverEqualsPaymentId`) covers it.
