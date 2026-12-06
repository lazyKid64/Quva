// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {QuvaVault} from "../../src/QuvaVault.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {AuthCaptureEscrow} from "commerce-payments/AuthCaptureEscrow.sol";

/// @notice Drives every agent, owner and anyone function of one vault with bounded random inputs, moves
///         time, and records ghost state. Properties that can only be judged at call time (what was true
///         when a payment was authorised) are checked here and recorded as violation counters.
contract Handler is Test {
    QuvaVault public immutable vault;
    MockUSDC public immutable usdc;
    address public immutable owner;
    address internal immutable relayer = makeAddr("relayer");
    AuthCaptureEscrow public immutable escrow;
    address public immutable collector;
    address public immutable operator;
    address public immutable thief = makeAddr("thief");

    address[4] internal sellers;
    string[4] internal origins;
    bytes32[2] internal resources = [keccak256("GET https://a.example/x"), keccak256("GET https://a.example/y")];

    // ------------------------------------------------------------- ghosts

    bytes32[] public paymentIds;
    mapping(bytes32 paymentId => bytes32) public digestOf;
    mapping(bytes32 paymentId => uint256) public timesAuthorized;
    bytes32[] public requestIds;
    mapping(bytes32 approvalKey => bytes32[]) internal _requestsFor;
    mapping(bytes32 requestId => uint256) public timesUsed;

    uint256 public initialBalance;
    uint256 public deposited;
    uint256 public collected;
    uint256 public withdrawn;
    /// @dev USDC that came back to the vault from the escrow (excess, void, reclaim).
    uint256 public returnedFromEscrow;
    mapping(bytes32 paymentId => bool) public isEscrow;

    // Violation counters (each must stay 0).
    uint256 public v2DayOverCap;
    uint256 public v4DoubleAuthorized;
    uint256 public v5BadSeller;
    uint256 public v6WhileFrozenOrPaused;
    uint256 public v7AgentChangedRules;
    uint256 public v8BadApprovalUse;
    uint256 public v9AbovePrice;
    uint256 public v10EarlyLoosen;
    uint256 public v11BadDigest;
    uint256 public v12UnexpectedOutflow;

    mapping(bytes32 => uint256) public calls;
    mapping(uint8 outcome => uint256) public outcomes;
    mapping(uint8 code => uint256) public blockCodes;

    constructor(
        QuvaVault vault_,
        MockUSDC usdc_,
        address owner_,
        address[4] memory sellers_,
        string[4] memory origins_,
        address operator_
    ) {
        vault = vault_;
        usdc = usdc_;
        owner = owner_;
        escrow = AuthCaptureEscrow(address(vault_.authCaptureEscrow()));
        collector = vault_.erc3009Collector();
        operator = operator_;
        sellers = sellers_;
        origins = origins_;
        initialBalance = usdc.balanceOf(address(vault));
    }

    // ===================================================== snapshots

    struct Rules {
        uint256 dailyCap;
        uint256 threshold;
        uint256 maxPerMinute;
        uint256 breakerBlocks;
        uint256 breakerWindow;
        uint256 agentCount;
        bytes32 agentsHash;
        bytes32 blockedHash;
        bytes32 tasksHash;
        bytes32 sellersHash;
        uint256 allowedCount;
    }

    function _rules() internal view returns (Rules memory r) {
        (r.dailyCap, r.threshold, r.maxPerMinute, r.breakerBlocks, r.breakerWindow) = vault.config();
        r.agentCount = vault.agentCount();
        for (uint256 i = 1; i <= r.agentCount; ++i) {
            r.agentsHash = keccak256(abi.encode(r.agentsHash, vault.agentKeyOf(i)));
        }
        for (uint256 i; i < 4; ++i) {
            r.blockedHash = keccak256(abi.encode(r.blockedHash, vault.blocked(sellers[i])));
        }
        uint256 n = vault.taskCount();
        for (uint256 t = 1; t <= n; ++t) {
            (uint256 agentId, uint256 budget,,, uint64 expiry, uint256 threshold, uint256 mpm,,,,) = vault.tasks(t);
            r.tasksHash = keccak256(abi.encode(r.tasksHash, agentId, budget, expiry, threshold, mpm));
            for (uint256 i; i < 4; ++i) {
                IQuvaVault.TaskSeller memory ts = vault.taskSeller(t, sellers[i]);
                r.sellersHash = keccak256(abi.encode(r.sellersHash, ts.originHash, ts.maxPrice, ts.tolBps));
                if (ts.allowed) r.allowedCount++;
            }
        }
    }

    /// @dev Invariant 10 at call level: outside executeChange, no global value is raised, no agent is
    ///      added and no seller is unblocked.
    modifier noLoosening() {
        Rules memory b = _rules();
        bool[4] memory wasBlocked;
        for (uint256 i; i < 4; ++i) {
            wasBlocked[i] = vault.blocked(sellers[i]);
        }
        _;
        Rules memory a = _rules();
        if (
            a.dailyCap > b.dailyCap || a.threshold > b.threshold || a.maxPerMinute > b.maxPerMinute
                || a.agentCount > b.agentCount
        ) v10EarlyLoosen++;
        for (uint256 i; i < 4; ++i) {
            if (wasBlocked[i] && !vault.blocked(sellers[i])) v10EarlyLoosen++;
        }
    }

    // ======================================================== agent

    /// @dev Mostly honest attempts (listed seller, right origin, near the quote) with a share of hostile ones,
    ///      so payments keep flowing while the breaker and blocks still get exercised.
    function authorize(
        uint256 taskSeed,
        uint256 sellerSeed,
        uint256 amount,
        uint256 originSeed,
        uint256 resourceSeed,
        uint256 validFor
    ) external noLoosening {
        uint256 taskCount = vault.taskCount();
        if (taskCount == 0) return;
        uint256 taskId = bound(taskSeed, 1, taskCount);
        // While frozen, paused, closed or expired, try only 1 in 8 times (still exercises invariant 6 and the
        // breaker) so blocked attempts do not lock every run into a permanent freeze.
        if (_inactive(taskId) && originSeed % 8 != 1) return;
        uint256 s = sellerSeed % 8 == 7 ? 3 : sellerSeed % 3;
        uint256 quote = vault.taskSeller(taskId, sellers[s]).maxPrice;
        if (quote == 0) quote = 1e6;
        AuthArgs memory a = AuthArgs({
            taskId: taskId,
            seller: sellers[s],
            amount: bound(amount, 0, (quote * 12) / 10),
            originHash: originSeed % 8 != 0 ? keccak256(bytes(origins[s])) : keccak256("https://evil.example"),
            resourceHash: resources[resourceSeed % 2],
            validBefore: block.timestamp + bound(validFor, 1, 600),
            escrow: false,
            authorizationExpiry: 0
        });
        calls["authorize"]++;
        _authorize(a);
    }

    /// @dev Honest agent payments (listed seller, right origin, within quote and threshold). Exposed three times
    ///      so the agent's normal flow gets more weight than any single owner action.
    function pay1(uint256 taskSeed, uint256 sellerSeed, uint256 amount) external noLoosening {
        _pay(taskSeed, sellerSeed, amount);
    }

    function pay2(uint256 taskSeed, uint256 sellerSeed, uint256 amount) external noLoosening {
        _pay(taskSeed, sellerSeed, amount);
    }

    function pay3(uint256 taskSeed, uint256 sellerSeed, uint256 amount) external noLoosening {
        _pay(taskSeed, sellerSeed, amount);
    }

    function _pay(uint256 taskSeed, uint256 sellerSeed, uint256 amount) internal {
        uint256 taskCount = vault.taskCount();
        if (taskCount == 0) return;
        uint256 taskId = bound(taskSeed, 1, taskCount);
        if (_inactive(taskId)) return;
        uint256 s = sellerSeed % 3;
        (,,,,, uint256 threshold,,,,,) = vault.tasks(taskId);
        uint256 cap = Math.min(vault.taskSeller(taskId, sellers[s]).maxPrice, threshold);
        calls["pay"]++;
        _authorize(
            AuthArgs({
                taskId: taskId,
                seller: sellers[s],
                amount: bound(amount, 0, cap),
                originHash: keccak256(bytes(origins[s])),
                resourceHash: resources[0],
                validBefore: block.timestamp + 300,
                escrow: false,
                authorizationExpiry: 0
            })
        );
    }

    function _inactive(uint256 taskId) internal view returns (bool) {
        (,,,, uint64 expiry,,, bool paused, bool closed,,) = vault.tasks(taskId);
        return vault.frozen() || paused || closed || block.timestamp >= expiry;
    }

    struct AuthArgs {
        uint256 taskId;
        address seller;
        uint256 amount;
        bytes32 originHash;
        bytes32 resourceHash;
        uint256 validBefore;
        bool escrow;
        uint48 authorizationExpiry;
    }

    struct Pre {
        bool frozen;
        bool paused;
        bool allowed;
        bool blocked;
        uint256 dailyCap;
        uint256 maxPrice;
        uint16 tolBps;
        Rules rules;
    }

    function _authorize(AuthArgs memory a) internal {
        Pre memory pre = _pre(a);
        (uint256 agentId,,,,,,,,,,) = vault.tasks(a.taskId);
        address key = vault.agentKeyOf(agentId);

        IQuvaVault.Outcome outcome;
        uint8 code;
        bytes32 paymentId;
        bytes32 requestId;
        vm.prank(key);
        if (a.escrow) {
            IQuvaVault.EscrowTerms memory terms = IQuvaVault.EscrowTerms({
                operator: operator,
                authorizationExpiry: a.authorizationExpiry,
                refundExpiry: a.authorizationExpiry + 1 days,
                receiverAuthorizer: address(0)
            });
            (outcome, code, paymentId, requestId) = vault.authorizeEscrow(
                a.taskId, a.seller, a.amount, a.originHash, a.resourceHash, a.validBefore, terms
            );
        } else {
            (outcome, code, paymentId, requestId) =
                vault.authorize(a.taskId, a.seller, a.amount, a.originHash, a.resourceHash, a.validBefore);
        }

        _checkAgentDidNotChangeRules(pre.rules);
        outcomes[uint8(outcome)]++;
        if (outcome == IQuvaVault.Outcome.Blocked) blockCodes[code]++;
        bytes32 approvalKey = keccak256(abi.encode(a.taskId, a.seller, a.resourceHash));

        if (outcome == IQuvaVault.Outcome.NeedsApproval) {
            bytes32[] storage list = _requestsFor[approvalKey];
            if (list.length == 0 || list[list.length - 1] != requestId) {
                list.push(requestId);
                requestIds.push(requestId);
            }
            return;
        }
        if (outcome != IQuvaVault.Outcome.Authorized) return;

        if (pre.frozen || pre.paused) v6WhileFrozenOrPaused++;
        if (!pre.allowed || pre.blocked) v5BadSeller++;
        if (a.amount > Math.mulDiv(pre.maxPrice, 10_000 + pre.tolBps, 10_000)) v9AbovePrice++;
        if (vault.dayUsed(block.timestamp / 1 days) > pre.dailyCap) v2DayOverCap++;

        if (++timesAuthorized[paymentId] > 1) v4DoubleAuthorized++;
        bytes32 digest = a.escrow
            ? _expectedReceiveDigest(_expectedInfo(paymentId, a))
            : _expectedDigest(a.seller, a.amount, a.validBefore, paymentId);
        if (vault.approvedDigest(digest) != paymentId) v11BadDigest++;
        isEscrow[paymentId] = a.escrow;
        paymentIds.push(paymentId);
        digestOf[paymentId] = digest;

        _checkApprovalUse(approvalKey);
    }

    /// @dev The real MCP flow: the owner approves a pending request, then the agent asks again for the same
    ///      seller, amount and resource.
    function authorizeAfterApproval(uint256 seed) external noLoosening {
        if (requestIds.length == 0) return;
        bytes32 requestId = requestIds[seed % requestIds.length];
        (uint256 taskId, address seller, uint256 maxAmount, bytes32 resourceHash, uint64 expiresAt,
            IQuvaVault.ApprovalStatus status) = vault.approvals(requestId);
        if (block.timestamp >= expiresAt) return;
        if (status != IQuvaVault.ApprovalStatus.Pending && status != IQuvaVault.ApprovalStatus.Granted) return;
        (,,,,,,, bool paused,,,) = vault.tasks(taskId);
        if (vault.frozen() || paused) return;
        if (status == IQuvaVault.ApprovalStatus.Pending) {
            vm.prank(owner);
            vault.approve(requestId);
        }
        uint256 s;
        while (sellers[s] != seller) ++s;
        calls["authorizeAfterApproval"]++;
        _authorize(
            AuthArgs({
                taskId: taskId,
                seller: seller,
                amount: maxAmount,
                originHash: keccak256(bytes(origins[s])),
                resourceHash: resourceHash,
                validBefore: block.timestamp + 300,
                escrow: false,
                authorizationExpiry: 0
            })
        );
    }

    function _pre(AuthArgs memory a) internal view returns (Pre memory pre) {
        pre.frozen = vault.frozen();
        (,,,,,,, pre.paused,,,) = vault.tasks(a.taskId);
        IQuvaVault.TaskSeller memory ts = vault.taskSeller(a.taskId, a.seller);
        pre.allowed = ts.allowed;
        pre.maxPrice = ts.maxPrice;
        pre.tolBps = ts.tolBps;
        pre.blocked = vault.blocked(a.seller);
        (pre.dailyCap,,,,) = vault.config();
        pre.rules = _rules();
    }

    /// @dev Invariant 7 at call level: an agent call never changes config, task limits, seller terms or
    ///      agents. The breaker may only take allowances away.
    function _checkAgentDidNotChangeRules(Rules memory b) internal {
        Rules memory a = _rules();
        if (
            a.dailyCap != b.dailyCap || a.threshold != b.threshold || a.maxPerMinute != b.maxPerMinute
                || a.breakerBlocks != b.breakerBlocks || a.breakerWindow != b.breakerWindow || a.agentCount != b.agentCount
                || a.agentsHash != b.agentsHash || a.blockedHash != b.blockedHash || a.tasksHash != b.tasksHash
                || a.sellersHash != b.sellersHash || a.allowedCount > b.allowedCount
        ) v7AgentChangedRules++;
    }

    /// @dev Invariant 8 at call level: an approval turns Used at most once, only from Granted, never late.
    function _checkApprovalUse(bytes32 approvalKey) internal {
        bytes32[] storage list = _requestsFor[approvalKey];
        for (uint256 i; i < list.length; ++i) {
            (,,,, uint64 expiresAt, IQuvaVault.ApprovalStatus status) = vault.approvals(list[i]);
            if (status == IQuvaVault.ApprovalStatus.Used && timesUsed[list[i]] == 0) {
                timesUsed[list[i]] = 1;
                if (block.timestamp >= expiresAt) v8BadApprovalUse++;
            }
        }
    }

    function flagDispute(uint256 seed, bytes32 evidence) external noLoosening {
        if (paymentIds.length == 0) return;
        bytes32 paymentId = paymentIds[seed % paymentIds.length];
        (uint256 taskId,,,,,) = vault.payments(paymentId);
        (uint256 agentId,,,,,,,,,,) = vault.tasks(taskId);
        Rules memory b = _rules();
        uint256 balance = usdc.balanceOf(address(vault));
        vm.prank(vault.agentKeyOf(agentId));
        vault.flagDispute(paymentId, evidence);
        _checkAgentDidNotChangeRules(b);
        if (usdc.balanceOf(address(vault)) != balance) v12UnexpectedOutflow++;
        calls["flagDispute"]++;
    }

    // ======================================================== owner

    function createTask(uint256 budget, uint256 threshold, uint256 rate, uint256 life, uint256 priceSeed)
        external
        noLoosening
    {
        (uint256 cap, uint256 defThreshold, uint256 defRate,,) = vault.config();
        IQuvaVault.TaskParams memory p;
        p.name = "fuzz";
        p.agentId = bound(budget, 1, vault.agentCount());
        p.budget = bound(budget, 0, cap);
        p.approvalThreshold = bound(threshold, 0, defThreshold);
        p.maxPerMinute = bound(rate, 0, defRate);
        p.expiry = uint64(block.timestamp + bound(life, 1 hours, 3 hours));
        p.sellers = new address[](3);
        p.origins = new string[](3);
        p.originHashes = new bytes32[](3);
        p.maxPrices = new uint256[](3);
        p.tolBps = new uint16[](3);
        for (uint256 i; i < 3; ++i) {
            p.sellers[i] = sellers[i];
            p.origins[i] = origins[i];
            p.originHashes[i] = keccak256(bytes(origins[i]));
            p.maxPrices[i] = bound(uint256(keccak256(abi.encode(priceSeed, i))), 0.1e6, 5e6);
            p.tolBps[i] = uint16(bound(uint256(keccak256(abi.encode(priceSeed, i, "tol"))), 0, 2000));
        }
        vm.prank(owner);
        vault.createTask(p);
        calls["createTask"]++;
    }

    function approve(uint256 seed) external noLoosening {
        if (requestIds.length == 0) return;
        vm.prank(owner);
        try vault.approve(requestIds[seed % requestIds.length]) {
            calls["approve"]++;
        } catch {}
    }

    function reject(uint256 seed) external noLoosening {
        if (requestIds.length == 0) return;
        vm.prank(owner);
        try vault.reject(requestIds[seed % requestIds.length]) {
            calls["reject"]++;
        } catch {}
    }

    function freeze(uint256 seed) external noLoosening {
        if (seed % 4 != 0) return; // disruptive: act on ~1 in 4 calls
        vm.prank(owner);
        try vault.freeze() {
            calls["freeze"]++;
        } catch {}
    }

    function unfreeze() external noLoosening {
        vm.prank(owner);
        vault.unfreeze();
        calls["unfreeze"]++;
    }

    function pauseTask(uint256 seed) external noLoosening {
        if (seed % 4 != 0) return; // disruptive: act on ~1 in 4 calls
        uint256 n = vault.taskCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.pauseTask(bound(seed, 1, n)) {
            calls["pauseTask"]++;
        } catch {}
    }

    function unpauseTask(uint256 seed) external noLoosening {
        uint256 n = vault.taskCount();
        if (n == 0) return;
        vm.prank(owner);
        vault.unpauseTask(bound(seed, 1, n));
        calls["unpauseTask"]++;
    }

    function closeTask(uint256 seed) external noLoosening {
        if (seed % 4 != 0) return; // disruptive: act on ~1 in 4 calls
        uint256 n = vault.taskCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.closeTask(bound(seed, 1, n)) {
            calls["closeTask"]++;
        } catch {}
    }

    function lowerTask(uint256 seed, uint256 cut) external noLoosening {
        if (seed % 4 != 0) return; // disruptive: act on ~1 in 4 calls
        uint256 n = vault.taskCount();
        if (n == 0) return;
        uint256 taskId = bound(seed, 1, n);
        (, uint256 budget, uint256 spent, uint256 reserved,, uint256 threshold, uint256 rate,,,,) = vault.tasks(taskId);
        uint256 newBudget = bound(cut, spent + reserved, budget);
        vm.prank(owner);
        try vault.lowerTask(taskId, newBudget, threshold / 2, rate / 2) {
            calls["lowerTask"]++;
        } catch {}
    }

    function removeTaskSeller(uint256 seed, uint256 sellerSeed) external noLoosening {
        if (seed % 4 != 0) return; // disruptive: act on ~1 in 4 calls
        uint256 n = vault.taskCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.removeTaskSeller(bound(seed, 1, n), sellers[sellerSeed % 4]) {
            calls["removeTaskSeller"]++;
        } catch {}
    }

    function lowerTaskSellerPrice(uint256 seed, uint256 sellerSeed, uint256 price) external noLoosening {
        if (seed % 4 != 0) return; // disruptive: act on ~1 in 4 calls
        uint256 n = vault.taskCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.lowerTaskSellerPrice(bound(seed, 1, n), sellers[sellerSeed % 4], bound(price, 0, 5e6)) {
            calls["lowerTaskSellerPrice"]++;
        } catch {}
    }

    function reallowTaskSeller(uint256 seed, uint256 sellerSeed) external noLoosening {
        uint256 n = vault.taskCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.reallowTaskSeller(bound(seed, 1, n), sellers[sellerSeed % 4]) {
            calls["reallowTaskSeller"]++;
        } catch {}
    }

    function setDailyCapLower(uint256 value) external noLoosening {
        (uint256 cap,,,,) = vault.config();
        if (cap == 0) return;
        vm.prank(owner);
        vault.setDailyCapLower(bound(value, (cap * 9) / 10, cap - 1));
        calls["setDailyCapLower"]++;
    }

    function setDefaultThresholdLower(uint256 value) external noLoosening {
        (, uint256 threshold,,,) = vault.config();
        if (threshold == 0) return;
        vm.prank(owner);
        vault.setDefaultThresholdLower(bound(value, 0, threshold - 1));
        calls["setDefaultThresholdLower"]++;
    }

    function setDefaultMaxPerMinuteLower(uint256 value) external noLoosening {
        (,, uint256 rate,,) = vault.config();
        if (rate == 0) return;
        vm.prank(owner);
        vault.setDefaultMaxPerMinuteLower(bound(value, 0, rate - 1));
        calls["setDefaultMaxPerMinuteLower"]++;
    }

    function blockSeller(uint256 sellerSeed) external noLoosening {
        if (sellerSeed % 4 != 3 && sellerSeed % 16 != 0) return; // mostly the outsider, sometimes a real seller
        vm.prank(owner);
        try vault.blockSeller(sellers[sellerSeed % 4]) {
            calls["blockSeller"]++;
        } catch {}
    }

    function proposeChange(uint256 keySeed, uint256 value) external noLoosening {
        IQuvaVault.ChangeKey key = IQuvaVault.ChangeKey(keySeed % 5);
        if (key == IQuvaVault.ChangeKey.DAILY_CAP) value = bound(value, 1e6, 200e6);
        else if (key == IQuvaVault.ChangeKey.DEFAULT_THRESHOLD) value = bound(value, 0, 10e6);
        else if (key == IQuvaVault.ChangeKey.DEFAULT_MAX_PER_MINUTE) value = bound(value, 0, 30);
        else if (key == IQuvaVault.ChangeKey.UNBLOCK_SELLER) value = uint256(uint160(sellers[value % 4]));
        else value = uint256(uint160(makeAddr(string(abi.encode("agent", value % 3)))));
        vm.prank(owner);
        vault.proposeChange(key, value);
        calls["proposeChange"]++;
    }

    function cancelChange(uint256 seed) external noLoosening {
        uint256 n = vault.changeCount();
        if (n == 0) return;
        vm.prank(owner);
        try vault.cancelChange(bound(seed, 1, n)) {
            calls["cancelChange"]++;
        } catch {}
    }

    function rotateAgent(uint256 seed, uint256 keySeed) external noLoosening {
        uint256 agentId = bound(seed, 1, vault.agentCount()); // before the prank, which the next call uses
        address key = makeAddr(string(abi.encode("rotated", keySeed % 3)));
        vm.prank(owner);
        vault.rotateAgent(agentId, key);
        calls["rotateAgent"]++;
    }

    function confirmDispute(uint256 seed) external noLoosening {
        if (paymentIds.length == 0) return;
        vm.prank(owner);
        try vault.confirmDispute(paymentIds[seed % paymentIds.length]) {
            calls["confirmDispute"]++;
        } catch {}
    }

    function deposit(uint256 amount) external noLoosening {
        amount = bound(amount, 0, 20e6);
        usdc.mint(owner, amount);
        vm.startPrank(owner);
        usdc.approve(address(vault), amount);
        vault.deposit(amount);
        vm.stopPrank();
        deposited += amount;
        calls["deposit"]++;
    }

    function withdraw(uint256 amount) external noLoosening {
        uint256 before = usdc.balanceOf(owner);
        vm.prank(owner);
        try vault.withdraw(bound(amount, 0, 10e6)) {
            withdrawn += usdc.balanceOf(owner) - before;
            calls["withdraw"]++;
        } catch {}
    }

    function withdrawAll() external noLoosening {
        uint256 before = usdc.balanceOf(owner);
        vm.prank(owner);
        vault.withdrawAll();
        withdrawn += usdc.balanceOf(owner) - before;
        calls["withdrawAll"]++;
    }

    // ======================================================== anyone

    function settle(uint256 seed) external noLoosening {
        if (paymentIds.length == 0) return;
        try vault.settle(paymentIds[seed % paymentIds.length]) {
            calls["settle"]++;
        } catch {}
    }

    function release(uint256 seed) external noLoosening {
        if (paymentIds.length == 0) return;
        try vault.release(paymentIds[seed % paymentIds.length]) {
            calls["release"]++;
        } catch {}
    }

    /// @dev The only place loosening is allowed to land; checks it is not early.
    function executeChange(uint256 seed) external {
        uint256 n = vault.changeCount();
        if (n == 0) return;
        uint256 changeId = bound(seed, 1, n);
        (,, uint64 executeAfter,) = vault.changes(changeId);
        try vault.executeChange(changeId) {
            if (block.timestamp < executeAfter) v10EarlyLoosen++;
            calls["executeChange"]++;
        } catch {}
    }

    /// @dev A seller (via a relayer) pulls an authorised payment with USDC transferWithAuthorization.
    function collect(uint256 seed) external noLoosening {
        if (paymentIds.length == 0) return;
        bytes32 paymentId = paymentIds[seed % paymentIds.length];
        (, address seller, uint256 amount, uint64 validBefore,,) = vault.payments(paymentId);
        vm.prank(relayer);
        try usdc.transferWithAuthorization(address(vault), seller, amount, 0, validBefore, paymentId, hex"01") {
            collected += amount;
            calls["collect"]++;
        } catch {}
    }

    /// @dev Tries to pull money with something the vault never approved. Must always fail.
    function forgeCollect(uint256 seed, uint256 amount, address to) external noLoosening {
        bytes32 nonce = paymentIds.length > 0 && seed % 2 == 0
            ? paymentIds[seed % paymentIds.length]
            : keccak256(abi.encode(seed));
        amount = bound(amount, 1, 10e6);
        // Skip the (vanishingly rare) case where the fuzzer rebuilt a genuinely approved authorisation.
        if (vault.approvedDigest(_expectedDigest(to, amount, block.timestamp + 60, nonce)) != bytes32(0)) return;
        vm.prank(relayer);
        try usdc.transferWithAuthorization(address(vault), to, amount, 0, block.timestamp + 60, nonce, hex"01") {
            v12UnexpectedOutflow++;
        } catch {}
        calls["forgeCollect"]++;
    }

    function warp(uint256 secondsAhead) external noLoosening {
        vm.warp(block.timestamp + bound(secondsAhead, 1, 120));
        calls["warp"]++;
    }

    // ================================================== auth-capture

    /// @dev Honest pay-on-delivery payments through the seller's registered operator.
    function payEscrow(uint256 taskSeed, uint256 sellerSeed, uint256 amount, uint256 holdFor) external noLoosening {
        uint256 taskCount = vault.taskCount();
        if (taskCount == 0) return;
        uint256 taskId = bound(taskSeed, 1, taskCount);
        if (_inactive(taskId)) return;
        uint256 s = sellerSeed % 3;
        (,,,,, uint256 threshold,,,,,) = vault.tasks(taskId);
        uint256 cap = Math.min(vault.taskSeller(taskId, sellers[s]).maxPrice, threshold);
        if (cap == 0) return;
        calls["payEscrow"]++;
        _authorize(
            AuthArgs({
                taskId: taskId,
                seller: sellers[s],
                amount: bound(amount, 1, cap),
                originHash: keccak256(bytes(origins[s])),
                resourceHash: resources[1],
                validBefore: block.timestamp + 300,
                escrow: true,
                authorizationExpiry: uint48(block.timestamp + bound(holdFor, 300, 1 hours))
            })
        );
    }

    /// @dev The operator moves an authorised payment into escrow, sometimes for less than the maximum
    ///      (the collector then returns the rest to the vault).
    function escrowPull(uint256 seed, uint256 amount) external noLoosening {
        bytes32 paymentId = _anyEscrow(seed);
        if (paymentId == bytes32(0)) return;
        AuthCaptureEscrow.PaymentInfo memory info = _vaultInfo(paymentId);
        if (info.maxAmount == 0) return;
        uint256 before = usdc.balanceOf(address(vault));
        vm.prank(operator);
        try escrow.authorize(info, bound(amount, 1, info.maxAmount), collector, hex"01") {
            collected += before - usdc.balanceOf(address(vault));
            calls["escrowPull"]++;
        } catch {}
    }

    function escrowCapture(uint256 seed, uint256 amount) external noLoosening {
        bytes32 paymentId = _anyEscrow(seed);
        if (paymentId == bytes32(0)) return;
        AuthCaptureEscrow.PaymentInfo memory info = _vaultInfo(paymentId);
        uint256 balance = usdc.balanceOf(address(vault));
        vm.prank(operator);
        try escrow.capture(info, bound(amount, 1, 10e6), 0, address(0)) {
            calls["escrowCapture"]++;
        } catch {}
        if (usdc.balanceOf(address(vault)) != balance) v12UnexpectedOutflow++;
    }

    function escrowVoid(uint256 seed) external noLoosening {
        if (seed % 4 != 0) return;
        bytes32 paymentId = _anyEscrow(seed);
        if (paymentId == bytes32(0)) return;
        AuthCaptureEscrow.PaymentInfo memory info = _vaultInfo(paymentId);
        uint256 before = usdc.balanceOf(address(vault));
        vm.prank(operator);
        try escrow.void(info) {
            returnedFromEscrow += usdc.balanceOf(address(vault)) - before;
            calls["escrowVoid"]++;
        } catch {}
    }

    function reclaim(uint256 seed) external noLoosening {
        bytes32 paymentId = _anyEscrow(seed);
        if (paymentId == bytes32(0)) return;
        uint256 before = usdc.balanceOf(address(vault));
        try vault.reclaim(paymentId) {
            returnedFromEscrow += usdc.balanceOf(address(vault)) - before;
            calls["reclaim"]++;
        } catch {}
    }

    /// @dev Tries to pull an approved escrow payment with a changed PaymentInfo (receiver, operator, fees,
    ///      amount or expiry). Must always fail.
    function forgeEscrow(uint256 seed, uint256 field) external noLoosening {
        bytes32 paymentId = _anyEscrow(seed);
        if (paymentId == bytes32(0)) return;
        AuthCaptureEscrow.PaymentInfo memory info = _vaultInfo(paymentId);
        address caller = operator;
        uint256 f = field % 6;
        if (f == 0) info.receiver = thief;
        else if (f == 1) (info.operator, caller) = (thief, thief);
        else if (f == 2) (info.maxFeeBps, info.feeReceiver) = (1000, thief);
        else if (f == 3) info.maxAmount += 1;
        else if (f == 4) info.authorizationExpiry = info.refundExpiry;
        else caller = thief;
        uint256 balance = usdc.balanceOf(address(vault));
        vm.prank(caller);
        try escrow.authorize(info, info.maxAmount, collector, hex"01") {
            v12UnexpectedOutflow++;
        } catch {}
        if (usdc.balanceOf(address(vault)) != balance) v12UnexpectedOutflow++;
        calls["forgeEscrow"]++;
    }

    function _anyEscrow(uint256 seed) internal view returns (bytes32) {
        uint256 n = paymentIds.length;
        for (uint256 i; i < n; ++i) {
            bytes32 paymentId = paymentIds[(seed % n + i) % n];
            if (isEscrow[paymentId]) return paymentId;
        }
        return bytes32(0);
    }

    /// @dev The PaymentInfo the vault committed to, read back from its storage.
    function _vaultInfo(bytes32 paymentId) internal view returns (AuthCaptureEscrow.PaymentInfo memory info) {
        (, address seller, uint256 amount, uint64 validBefore,,) = vault.payments(paymentId);
        (address op, uint48 authExpiry, uint48 refundExpiry,) = vault.escrowTerms(paymentId);
        info = _info(op, seller, amount, validBefore, authExpiry, refundExpiry, paymentId);
    }

    /// @dev The PaymentInfo the handler asked for: registered operator, listed seller, no fees.
    function _expectedInfo(bytes32 paymentId, AuthArgs memory a)
        internal
        view
        returns (AuthCaptureEscrow.PaymentInfo memory)
    {
        return _info(
            vault.captureOperator(a.seller),
            a.seller,
            a.amount,
            a.validBefore,
            a.authorizationExpiry,
            a.authorizationExpiry + 1 days,
            paymentId
        );
    }

    function _info(
        address op,
        address seller,
        uint256 amount,
        uint256 validBefore,
        uint48 authExpiry,
        uint48 refundExpiry,
        bytes32 paymentId
    ) internal view returns (AuthCaptureEscrow.PaymentInfo memory) {
        return AuthCaptureEscrow.PaymentInfo({
            operator: op,
            payer: address(vault),
            receiver: seller,
            token: address(usdc),
            maxAmount: uint120(amount),
            preApprovalExpiry: uint48(validBefore),
            authorizationExpiry: authExpiry,
            refundExpiry: refundExpiry,
            minFeeBps: 0,
            maxFeeBps: 0,
            feeReceiver: address(0),
            salt: uint256(paymentId)
        });
    }

    /// @dev A ReceiveWithAuthorization from the vault to the official collector, nonce = payer-agnostic hash.
    function _expectedReceiveDigest(AuthCaptureEscrow.PaymentInfo memory info) internal view returns (bytes32) {
        info.payer = address(0);
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                address(vault),
                collector,
                uint256(info.maxAmount),
                0,
                uint256(info.preApprovalExpiry),
                escrow.getHash(info)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }

    /// @dev Whether an Open payment's authorisation was already used (USDC nonce or escrow collected flag).
    function usedButOpen(bytes32 paymentId) external view returns (bool) {
        (,,,,, IQuvaVault.PaymentStatus status) = vault.payments(paymentId);
        if (status != IQuvaVault.PaymentStatus.Open) return false;
        if (!isEscrow[paymentId]) return usdc.authorizationState(address(vault), paymentId);
        (bool done,,) = escrow.paymentState(escrow.getHash(_vaultInfo(paymentId)));
        return done;
    }

    // ======================================================== views

    function paymentCount() external view returns (uint256) {
        return paymentIds.length;
    }

    function _expectedDigest(address seller, uint256 amount, uint256 validBefore, bytes32 nonce)
        internal
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), address(vault), seller, amount, 0, validBefore, nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }
}
