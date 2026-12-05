// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IUSDC} from "./interfaces/IUSDC.sol";
import {IQuvaVault} from "./interfaces/IQuvaVault.sol";
import {IAuthCaptureEscrow} from "./interfaces/IAuthCaptureEscrow.sol";

/// @title QuvaVault
/// @notice A USDC wallet for AI agents. Agents can only ask for a payment to be approved; the vault decides
///         onchain and, when it approves, makes one exact EIP-3009 authorisation valid through ERC-1271: a
///         TransferWithAuthorization to the seller (`exact`), or a ReceiveWithAuthorization to the official
///         commerce-payments collector for a PaymentInfo the vault built itself (`auth-capture`, SPEC 11).
/// @dev Deployed as an EIP-1167 clone by QuvaVaultFactory. ReentrancyGuard is OpenZeppelin's stateless
///      (namespaced-storage) guard, which OpenZeppelin v5.5+ recommends for upgradeable/clone contracts.
contract QuvaVault is IQuvaVault, Ownable2StepUpgradeable, ReentrancyGuard {
    using SafeERC20 for IUSDC;

    // ------------------------------------------------------------ constants

    uint8 public constant FROZEN = 1;
    uint8 public constant TASK_INACTIVE = 2;
    uint8 public constant PAYEE_NOT_ALLOWED = 3;
    uint8 public constant PRICE_ABOVE_QUOTE = 4;
    uint8 public constant OVER_BUDGET = 5;
    uint8 public constant OVER_DAILY_CAP = 6;
    uint8 public constant OPERATOR_NOT_ALLOWED = 7;

    uint8 public constant ESCALATE_OVER_THRESHOLD = 1;
    uint8 public constant ESCALATE_NEW_SELLER = 2;
    uint8 public constant ESCALATE_TOO_FAST = 4;

    uint256 public constant DELAY = 600;
    uint256 public constant MAX_VALIDITY = 10 minutes;
    uint256 public constant MAX_CAPTURE_WINDOW = 1 hours;
    /// @dev x402 auth-capture salt binding: salt = keccak256(abi.encode(typehash, receiverAuthorizer, policy, saltNonce)).
    bytes32 private constant SALT_BINDING_TYPEHASH =
        keccak256("x402AuthCaptureSaltBinding(address receiverAuthorizer,address policy,uint256 saltNonce)");
    uint256 public constant APPROVAL_TTL = 300;
    uint256 public constant MINUTE = 60;
    uint256 public constant BREAKER_BLOCKS = 3;
    uint256 private constant BPS = 10_000;
    bytes4 private constant ERC1271_MAGIC = 0x1626ba7e;
    bytes4 private constant ERC1271_INVALID = 0xffffffff;

    // ----------------------------------------------------------- immutables

    /// @notice commerce-payments AuthCaptureEscrow and its ERC-3009 collector. Zero disables auth-capture.
    ///         Immutable in the implementation, so every clone shares them.
    IAuthCaptureEscrow public immutable authCaptureEscrow;
    address public immutable erc3009Collector;

    // ---------------------------------------------------------------- state

    IUSDC public usdc;
    Config public config;

    mapping(uint256 dayIndex => uint256) public dayUsed;
    uint256 public totalReserved;
    mapping(address seller => bool) public blocked;
    mapping(address seller => bool) public seenSeller;
    bool public frozen;

    uint256 public agentCount;
    mapping(uint256 agentId => address) public agentKeyOf;

    uint256 public taskCount;
    mapping(uint256 taskId => Task) public tasks;
    mapping(uint256 taskId => mapping(address seller => TaskSeller)) private _taskSellers;

    uint256 public paymentCounter;
    mapping(bytes32 paymentId => Payment) public payments;
    mapping(bytes32 digest => bytes32 paymentId) public approvedDigest;

    uint256 public approvalCounter;
    mapping(bytes32 requestId => Approval) public approvals;
    /// @dev keccak256(taskId, seller, resourceHash) => most recent request for it.
    mapping(bytes32 approvalKey => bytes32 requestId) private _latestRequest;

    uint256 public changeCount;
    mapping(uint256 changeId => Change) public changes;

    mapping(bytes32 paymentId => bool) public flagged;
    mapping(bytes32 paymentId => bool) private _disputeConfirmed;
    mapping(address seller => uint256) public confirmedDisputes;

    uint256 private _lastAutoPauseTask;
    uint256 private _lastAutoPauseAt;

    /// @notice The auth-capture operator (x402 captureAuthorizer) each seller may use. Owner-set.
    mapping(address seller => address) public captureOperator;
    mapping(bytes32 paymentId => EscrowTerms) public escrowTerms;

    // -------------------------------------------------------- construction

    constructor(address escrow_, address collector_) {
        if ((escrow_ == address(0)) != (collector_ == address(0))) revert InvalidAddress();
        authCaptureEscrow = IAuthCaptureEscrow(escrow_);
        erc3009Collector = collector_;
        _disableInitializers();
    }

    function initialize(address owner_, address usdc_, address firstAgent, Config calldata cfg) external initializer {
        if (owner_ == address(0) || usdc_ == address(0) || firstAgent == address(0)) revert InvalidAddress();
        if (cfg.breakerBlocks != BREAKER_BLOCKS || cfg.breakerWindow == 0) revert InvalidConfig();
        __Ownable_init(owner_);
        __Ownable2Step_init();
        usdc = IUSDC(usdc_);
        config = cfg;
        _addAgent(firstAgent);
    }

    // ------------------------------------------------------------ authorize

    /// @notice The only agent payment function. Never reverts for rule failures; see SPEC 3.4.
    function authorize(
        uint256 taskId,
        address seller,
        uint256 amount,
        bytes32 originHash,
        bytes32 resourceHash,
        uint256 validBefore
    ) external returns (Outcome outcome, uint8 code, bytes32 paymentId, bytes32 requestId) {
        (outcome, code, requestId) = _decide(taskId, seller, amount, originHash, resourceHash, validBefore, address(0));
        if (outcome != Outcome.Authorized) return (outcome, code, bytes32(0), requestId);

        paymentId = _authorizePayment(taskId, seller, amount, resourceHash, validBefore);
        approvedDigest[_digest(seller, amount, validBefore, paymentId)] = paymentId;
    }

    /// @notice `authorize` for the auth-capture scheme (SPEC 11): same checks, in the same order, plus the
    ///         seller's registered operator. On success the vault builds the PaymentInfo itself (receiver =
    ///         seller, token = USDC, maxAmount = amount, preApprovalExpiry = validBefore, no fees, salt =
    ///         paymentId) and approves only a ReceiveWithAuthorization to the official collector for it.
    function authorizeEscrow(
        uint256 taskId,
        address seller,
        uint256 amount,
        bytes32 originHash,
        bytes32 resourceHash,
        uint256 validBefore,
        EscrowTerms calldata terms
    ) external returns (Outcome outcome, uint8 code, bytes32 paymentId, bytes32 requestId) {
        if (erc3009Collector == address(0)) revert EscrowNotConfigured();
        if (
            terms.operator == address(0) || validBefore > terms.authorizationExpiry
                || terms.authorizationExpiry > block.timestamp + MAX_CAPTURE_WINDOW
                || terms.authorizationExpiry > terms.refundExpiry
        ) revert InvalidEscrowTerms();
        (outcome, code, requestId) = _decide(taskId, seller, amount, originHash, resourceHash, validBefore, terms.operator);
        if (outcome != Outcome.Authorized) return (outcome, code, bytes32(0), requestId);

        paymentId = _authorizePayment(taskId, seller, amount, resourceHash, validBefore);
        escrowTerms[paymentId] = terms;
        IAuthCaptureEscrow.PaymentInfo memory info = paymentInfo(paymentId);
        bytes32 paymentInfoHash = authCaptureEscrow.getHash(info);
        // The ERC-3009 nonce is the payer-agnostic PaymentInfo hash (TokenCollector._getHashPayerAgnostic).
        info.payer = address(0);
        approvedDigest[_receiveDigest(amount, validBefore, authCaptureEscrow.getHash(info))] = paymentId;
        emit PaymentEscrowTerms(paymentId, terms.operator, terms.authorizationExpiry, terms.refundExpiry, paymentInfoHash);
    }

    /// @notice ERC-1271. Valid only for the digest of an Open payment, before its validBefore.
    ///         The signature bytes are ignored.
    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        bytes32 paymentId = approvedDigest[hash];
        if (paymentId == bytes32(0)) return ERC1271_INVALID;
        Payment storage payment = payments[paymentId];
        if (payment.status != PaymentStatus.Open || block.timestamp >= payment.validBefore) return ERC1271_INVALID;
        return ERC1271_MAGIC;
    }

    // ----------------------------------------------------- settle / release

    /// @notice Anyone: books a collected payment as spent. An auth-capture payment becomes Escrowed (its
    ///         money sits in the escrow until the operator captures it or the vault reclaims it).
    function settle(bytes32 paymentId) external {
        Payment storage payment = payments[paymentId];
        if (payment.status != PaymentStatus.Open) revert PaymentNotOpen();
        if (!_collected(paymentId)) revert NonceNotUsed();

        Task storage task = tasks[payment.taskId];
        task.reserved -= payment.amount;
        task.spent += payment.amount;
        totalReserved -= payment.amount;
        if (escrowTerms[paymentId].operator == address(0)) {
            payment.status = PaymentStatus.Settled;
            emit PaymentSettled(paymentId);
        } else {
            payment.status = PaymentStatus.Escrowed;
            emit PaymentEscrowed(paymentId);
        }
    }

    function release(bytes32 paymentId) external {
        Payment storage payment = payments[paymentId];
        if (payment.status != PaymentStatus.Open) revert PaymentNotOpen();
        if (block.timestamp < payment.validBefore) revert NotExpiredYet();
        if (_collected(paymentId)) revert NonceAlreadyUsed();

        payment.status = PaymentStatus.Released;
        tasks[payment.taskId].reserved -= payment.amount;
        totalReserved -= payment.amount;
        dayUsed[payment.dayIndex] -= payment.amount;
        emit PaymentReleased(paymentId);
    }

    /// @notice Anyone, from the capture deadline: closes an escrowed payment. Pulls back whatever is still
    ///         held (the escrow only lets the payer, this vault, reclaim) and credits the task budget with
    ///         everything that came back: reclaimed, voided or refunded. Fully captured means Settled.
    function reclaim(bytes32 paymentId) external nonReentrant {
        Payment storage payment = payments[paymentId];
        if (payment.status != PaymentStatus.Escrowed) revert PaymentNotEscrowed();
        IAuthCaptureEscrow.PaymentInfo memory info = paymentInfo(paymentId);
        if (block.timestamp < info.authorizationExpiry) revert NotExpiredYet();

        (, uint120 capturable,) = authCaptureEscrow.paymentState(authCaptureEscrow.getHash(info));
        if (capturable != 0) authCaptureEscrow.reclaim(info);
        (,, uint120 kept) = authCaptureEscrow.paymentState(authCaptureEscrow.getHash(info));
        uint256 returned = payment.amount - kept;

        if (returned == 0) {
            payment.status = PaymentStatus.Settled;
            emit PaymentSettled(paymentId);
            return;
        }
        payment.status = PaymentStatus.Returned;
        tasks[payment.taskId].spent -= returned;
        dayUsed[payment.dayIndex] -= returned;
        emit PaymentReclaimed(paymentId, returned);
    }

    // ------------------------------------------------- owner: instant

    /// @notice Sets the auth-capture operator a seller may use (zero removes it). Instant: an operator can
    ///         only capture to the PaymentInfo receiver (an allowed seller) or return funds to the vault.
    function setCaptureOperator(address seller, address operator) external onlyOwner {
        if (seller == address(0)) revert InvalidAddress();
        captureOperator[seller] = operator;
        emit CaptureOperatorSet(seller, operator);
    }

    function createTask(TaskParams calldata p) external onlyOwner returns (uint256 taskId) {
        Config storage cfg = config;
        if (agentKeyOf[p.agentId] == address(0)) revert UnknownAgent();
        if (
            p.budget > cfg.dailyCap || p.approvalThreshold > cfg.defaultApprovalThreshold
                || p.maxPerMinute > cfg.defaultMaxPerMinute
        ) revert AboveGlobalLimit();
        uint256 n = p.sellers.length;
        if (
            p.expiry <= block.timestamp || p.originHashes.length != n || p.origins.length != n
                || p.maxPrices.length != n || p.tolBps.length != n
        ) revert InvalidTaskParams();

        taskId = ++taskCount;
        Task storage task = tasks[taskId];
        task.agentId = p.agentId;
        task.budget = p.budget;
        task.expiry = p.expiry;
        task.approvalThreshold = p.approvalThreshold;
        task.maxPerMinute = p.maxPerMinute;
        emit TaskCreated(taskId, p.name, p.agentId, p.budget, p.expiry, p.approvalThreshold, p.maxPerMinute);

        for (uint256 i; i < n; ++i) {
            _addTaskSeller(taskId, p.sellers[i], p.originHashes[i], p.origins[i], p.maxPrices[i], p.tolBps[i]);
        }
    }

    function approve(bytes32 requestId) external onlyOwner {
        Approval storage a = approvals[requestId];
        if (a.status != ApprovalStatus.Pending) revert ApprovalNotPending();
        if (block.timestamp >= a.expiresAt) revert ApprovalExpired();
        a.status = ApprovalStatus.Granted;
        emit ApprovalGranted(requestId);
    }

    function reject(bytes32 requestId) external onlyOwner {
        Approval storage a = approvals[requestId];
        if (a.status != ApprovalStatus.Pending) revert ApprovalNotPending();
        a.status = ApprovalStatus.Rejected;
        emit ApprovalRejected(requestId);
    }

    function unfreeze() external onlyOwner {
        frozen = false;
        emit Unfrozen();
    }

    function unpauseTask(uint256 taskId) external onlyOwner {
        _existingTask(taskId).paused = false;
        emit TaskUnpaused(taskId);
    }

    /// @notice Re-allows a seller that the breaker auto-blocked. Removed sellers cannot come back.
    function reallowTaskSeller(uint256 taskId, address seller) external onlyOwner {
        TaskSeller storage ts = _taskSellers[taskId][seller];
        if (ts.allowed || ts.originHash == bytes32(0)) revert SellerNotAutoBlocked();
        ts.allowed = true;
        emit TaskSellerReallowed(taskId, seller);
    }

    function rotateAgent(uint256 agentId, address newKey) external onlyOwner {
        address oldKey = agentKeyOf[agentId];
        if (oldKey == address(0)) revert UnknownAgent();
        if (newKey == address(0)) revert InvalidAddress();
        // AgentRotated is emitted on the next line.
        // forge-lint: disable-next-line(missing-events-access-control)
        agentKeyOf[agentId] = newKey;
        emit AgentRotated(agentId, oldKey, newKey);
    }

    function confirmDispute(bytes32 paymentId) external onlyOwner {
        if (!flagged[paymentId]) revert DisputeNotFlagged();
        if (_disputeConfirmed[paymentId]) revert DisputeAlreadyConfirmed();
        _disputeConfirmed[paymentId] = true;
        address seller = payments[paymentId].seller;
        confirmedDisputes[seller] += 1;
        emit DisputeConfirmed(paymentId, seller);
    }

    // ------------------------------------------- owner: tightening only

    function freeze() external onlyOwner {
        if (frozen) revert LoosensRule();
        frozen = true;
        emit Frozen();
    }

    function pauseTask(uint256 taskId) external onlyOwner {
        Task storage task = _existingTask(taskId);
        if (task.paused) revert LoosensRule();
        task.paused = true;
        emit TaskPaused(taskId);
    }

    function closeTask(uint256 taskId) external onlyOwner {
        Task storage task = _existingTask(taskId);
        if (task.closed) revert LoosensRule();
        task.closed = true;
        emit TaskClosed(taskId);
    }

    /// @notice Lowers a task's limits. Each value must be <= the current one and at least one must drop.
    function lowerTask(uint256 taskId, uint256 newBudget, uint256 newThreshold, uint256 newMaxPerMinute)
        external
        onlyOwner
    {
        Task storage task = _existingTask(taskId);
        if (newBudget > task.budget || newThreshold > task.approvalThreshold || newMaxPerMinute > task.maxPerMinute) {
            revert LoosensRule();
        }
        if (
            newBudget == task.budget && newThreshold == task.approvalThreshold && newMaxPerMinute == task.maxPerMinute
        ) revert LoosensRule();
        if (newBudget < task.spent + task.reserved) revert BudgetBelowCommitted();
        task.budget = newBudget;
        task.approvalThreshold = newThreshold;
        task.maxPerMinute = newMaxPerMinute;
        emit TaskLowered(taskId, newBudget, newThreshold, newMaxPerMinute);
    }

    function removeTaskSeller(uint256 taskId, address seller) external onlyOwner {
        if (_taskSellers[taskId][seller].originHash == bytes32(0)) revert SellerNotOnTask();
        delete _taskSellers[taskId][seller];
        emit TaskSellerRemoved(taskId, seller);
    }

    function lowerTaskSellerPrice(uint256 taskId, address seller, uint256 newMaxPrice) external onlyOwner {
        TaskSeller storage ts = _taskSellers[taskId][seller];
        if (ts.originHash == bytes32(0)) revert SellerNotOnTask();
        if (newMaxPrice >= ts.maxPrice) revert LoosensRule();
        ts.maxPrice = newMaxPrice;
        emit TaskSellerPriceLowered(taskId, seller, newMaxPrice);
    }

    function setDailyCapLower(uint256 value) external onlyOwner {
        if (value >= config.dailyCap) revert LoosensRule();
        config.dailyCap = value;
        emit RuleTightened(ChangeKey.DAILY_CAP, value);
    }

    function setDefaultThresholdLower(uint256 value) external onlyOwner {
        if (value >= config.defaultApprovalThreshold) revert LoosensRule();
        config.defaultApprovalThreshold = value;
        emit RuleTightened(ChangeKey.DEFAULT_THRESHOLD, value);
    }

    function setDefaultMaxPerMinuteLower(uint256 value) external onlyOwner {
        if (value >= config.defaultMaxPerMinute) revert LoosensRule();
        config.defaultMaxPerMinute = value;
        emit RuleTightened(ChangeKey.DEFAULT_MAX_PER_MINUTE, value);
    }

    function blockSeller(address seller) external onlyOwner {
        if (blocked[seller]) revert LoosensRule();
        blocked[seller] = true;
        emit SellerBlocked(seller);
    }

    // --------------------------------------------- owner: delayed loosening

    function proposeChange(ChangeKey key, uint256 value) external onlyOwner returns (uint256 changeId) {
        if (key == ChangeKey.UNBLOCK_SELLER || key == ChangeKey.ADD_AGENT) {
            if (value == 0 || value > type(uint160).max) revert InvalidAddress();
        }
        changeId = ++changeCount;
        uint64 executeAfter = SafeCast.toUint64(block.timestamp + DELAY);
        changes[changeId] = Change(key, value, executeAfter, ChangeStatus.Pending);
        emit ChangeProposed(changeId, key, value, executeAfter);
    }

    function cancelChange(uint256 changeId) external onlyOwner {
        Change storage change = changes[changeId];
        if (change.status != ChangeStatus.Pending) revert ChangeNotPending();
        change.status = ChangeStatus.Cancelled;
        emit ChangeCancelled(changeId);
    }

    /// @notice Anyone can apply a proposed change once its delay has passed.
    function executeChange(uint256 changeId) external {
        Change storage change = changes[changeId];
        if (change.status != ChangeStatus.Pending) revert ChangeNotPending();
        if (block.timestamp < change.executeAfter) revert ChangeNotDue();
        change.status = ChangeStatus.Done;

        ChangeKey key = change.key;
        uint256 value = change.value;
        if (key == ChangeKey.DAILY_CAP) config.dailyCap = value;
        else if (key == ChangeKey.DEFAULT_THRESHOLD) config.defaultApprovalThreshold = value;
        else if (key == ChangeKey.DEFAULT_MAX_PER_MINUTE) config.defaultMaxPerMinute = value;
        else if (key == ChangeKey.UNBLOCK_SELLER) blocked[address(SafeCast.toUint160(value))] = false;
        else _addAgent(address(SafeCast.toUint160(value)));
        emit ChangeExecuted(changeId);
    }

    // ------------------------------------------------------------- funds

    /// @notice Pulls USDC from the caller with transferFrom.
    function deposit(uint256 amount) external nonReentrant {
        emit Deposited(msg.sender, amount);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Pays owner() only, and never more than the unreserved balance.
    function withdraw(uint256 amount) external nonReentrant onlyOwner {
        if (amount > _freeBalance()) revert InsufficientFreeBalance();
        address to = owner();
        emit Withdrawn(to, amount);
        usdc.safeTransfer(to, amount);
    }

    /// @notice Freezes the vault, then sends the unreserved balance to owner().
    function withdrawAll() external nonReentrant onlyOwner {
        if (!frozen) {
            frozen = true;
            emit Frozen();
        }
        uint256 amount = _freeBalance();
        address to = owner();
        emit Withdrawn(to, amount);
        usdc.safeTransfer(to, amount);
    }

    // ------------------------------------------------------------- agents

    /// @notice Records a dispute flag. Moves no money and changes no score.
    function flagDispute(bytes32 paymentId, bytes32 evidenceHash) external {
        Payment storage payment = payments[paymentId];
        if (payment.status == PaymentStatus.None) revert UnknownPayment();
        if (msg.sender != agentKeyOf[tasks[payment.taskId].agentId]) revert NotTaskAgent();
        flagged[paymentId] = true;
        emit DisputeFlagged(paymentId, evidenceHash);
    }

    // -------------------------------------------------------------- views

    function taskSeller(uint256 taskId, address seller) external view returns (TaskSeller memory) {
        return _taskSellers[taskId][seller];
    }

    /// @notice Ownership can only move through the two-step transfer; renouncing would strand the funds.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // ----------------------------------------------------------- internal

    /// @dev SPEC 3.4 for both schemes: who may call, then checks 1 to 6, then (auth-capture only) the
    ///      seller's operator, then approvals. Returns Authorized without creating the payment.
    function _decide(
        uint256 taskId,
        address seller,
        uint256 amount,
        bytes32 originHash,
        bytes32 resourceHash,
        uint256 validBefore,
        address operator
    ) private returns (Outcome, uint8, bytes32) {
        Task storage task = tasks[taskId];
        if (msg.sender != agentKeyOf[task.agentId]) revert NotTaskAgent();
        if (validBefore <= block.timestamp || validBefore > block.timestamp + MAX_VALIDITY) {
            revert InvalidValidBefore();
        }

        uint8 code = _blockCode(taskId, task, seller, amount, originHash);
        if (code == 0 && operator != address(0) && operator != captureOperator[seller]) code = OPERATOR_NOT_ALLOWED;
        if (code != 0) {
            emit PaymentBlocked(taskId, seller, amount, code);
            _runBreaker(taskId, task, seller);
            return (Outcome.Blocked, code, bytes32(0));
        }
        return _approvalStep(taskId, task, seller, amount, resourceHash);
    }

    /// @dev Check 7 of SPEC 3.4: use a matching granted approval, or request one when the mask is non-zero.
    function _approvalStep(uint256 taskId, Task storage task, address seller, uint256 amount, bytes32 resourceHash)
        private
        returns (Outcome, uint8, bytes32)
    {
        bytes32 approvalKey = keccak256(abi.encode(taskId, seller, resourceHash));
        if (_useGrantedApproval(approvalKey, amount)) return (Outcome.Authorized, 0, bytes32(0));
        uint8 mask = _escalation(task, seller, amount);
        if (mask == 0) return (Outcome.Authorized, 0, bytes32(0));
        return (Outcome.NeedsApproval, mask, _requestApproval(approvalKey, taskId, seller, amount, resourceHash, mask));
    }

    /// @dev Checks 1 to 6 of SPEC 3.4, in order. Returns 0 when all pass.
    function _blockCode(uint256 taskId, Task storage task, address seller, uint256 amount, bytes32 originHash)
        private
        view
        returns (uint8)
    {
        TaskSeller storage ts = _taskSellers[taskId][seller];
        // A seller the breaker disallowed keeps its originHash; a removed or unknown one has none.
        if (frozen || task.paused || (!ts.allowed && ts.originHash != bytes32(0))) return FROZEN;
        if (task.closed || task.expiry == 0 || block.timestamp >= task.expiry) return TASK_INACTIVE;
        if (!ts.allowed || ts.originHash != originHash || blocked[seller]) return PAYEE_NOT_ALLOWED;
        // amount * BPS > maxPrice * (BPS + tolBps), without overflow.
        if (amount > Math.mulDiv(ts.maxPrice, BPS + ts.tolBps, BPS)) return PRICE_ABOVE_QUOTE;
        if (amount > task.budget - task.spent - task.reserved || amount > _freeBalance()) return OVER_BUDGET;
        if (dayUsed[block.timestamp / 1 days] + amount > config.dailyCap) return OVER_DAILY_CAP;
        return 0;
    }

    /// @dev Check 7 of SPEC 3.4: the escalation bitmask.
    function _escalation(Task storage task, address seller, uint256 amount) private view returns (uint8 mask) {
        if (amount > task.approvalThreshold) mask |= ESCALATE_OVER_THRESHOLD;
        if (!seenSeller[seller]) mask |= ESCALATE_NEW_SELLER;
        uint256 count = block.timestamp < task.minuteStart + MINUTE ? task.minuteCount : 0;
        if (count >= task.maxPerMinute) mask |= ESCALATE_TOO_FAST;
    }

    /// @dev Marks a matching Granted, unexpired approval as Used. Returns whether one was found.
    function _useGrantedApproval(bytes32 approvalKey, uint256 amount) private returns (bool) {
        Approval storage a = approvals[_latestRequest[approvalKey]];
        if (a.status != ApprovalStatus.Granted || block.timestamp >= a.expiresAt || amount > a.maxAmount) {
            return false;
        }
        a.status = ApprovalStatus.Used;
        return true;
    }

    /// @dev Creates an approval request, or reuses an identical Pending one. Reserves nothing.
    function _requestApproval(
        bytes32 approvalKey,
        uint256 taskId,
        address seller,
        uint256 amount,
        bytes32 resourceHash,
        uint8 mask
    ) private returns (bytes32 requestId) {
        requestId = _latestRequest[approvalKey];
        Approval storage a = approvals[requestId];
        if (a.status != ApprovalStatus.Pending || block.timestamp >= a.expiresAt || a.maxAmount != amount) {
            // Tagged so a requestId can never equal a paymentId (which uses the same counter shape).
            requestId = keccak256(abi.encode(address(this), "approval", taskId, ++approvalCounter));
            a = approvals[requestId];
            a.taskId = taskId;
            a.seller = seller;
            a.maxAmount = amount;
            a.resourceHash = resourceHash;
            a.expiresAt = SafeCast.toUint64(block.timestamp + APPROVAL_TTL);
            a.status = ApprovalStatus.Pending;
            _latestRequest[approvalKey] = requestId;
        }
        emit ApprovalRequested(requestId, taskId, seller, amount, resourceHash, mask, a.expiresAt);
    }

    /// @dev Stores an Open payment and reserves its amount. The caller approves the scheme's digest.
    function _authorizePayment(
        uint256 taskId,
        address seller,
        uint256 amount,
        bytes32 resourceHash,
        uint256 validBefore
    ) private returns (bytes32 paymentId) {
        Task storage task = tasks[taskId];
        uint256 day = block.timestamp / 1 days;
        paymentId = keccak256(abi.encode(address(this), taskId, ++paymentCounter));
        payments[paymentId] = Payment(taskId, seller, amount, SafeCast.toUint64(validBefore), SafeCast.toUint64(day), PaymentStatus.Open);

        task.reserved += amount;
        totalReserved += amount;
        dayUsed[day] += amount;
        seenSeller[seller] = true;
        if (block.timestamp >= task.minuteStart + MINUTE) {
            task.minuteStart = SafeCast.toUint64(block.timestamp);
            task.minuteCount = 1;
        } else {
            task.minuteCount += 1;
        }
        emit PaymentAuthorized(paymentId, taskId, seller, amount, resourceHash, validBefore);
    }

    /// @dev SPEC 3.5: the EIP-3009 TransferWithAuthorization digest from this vault to `seller`,
    ///      using the type hash and domain separator read from USDC.
    function _digest(address seller, uint256 amount, uint256 validBefore, bytes32 nonce)
        private
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), address(this), seller, amount, 0, validBefore, nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }

    /// @dev SPEC 11: the EIP-3009 ReceiveWithAuthorization digest from this vault to the official collector,
    ///      for exactly `amount` (the PaymentInfo maxAmount) until `validBefore` (its preApprovalExpiry).
    function _receiveDigest(uint256 amount, uint256 validBefore, bytes32 nonce) private view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), address(this), erc3009Collector, amount, 0, validBefore, nonce
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
    }

    /// @notice The PaymentInfo the vault commits to for an auth-capture payment. Nothing in it comes from the
    ///         seller except the operator (which must be the one the owner registered for that seller), the
    ///         deadlines (bounded in authorizeEscrow) and the receiverAuthorizer (which only feeds the salt).
    function paymentInfo(bytes32 paymentId) public view returns (IAuthCaptureEscrow.PaymentInfo memory) {
        Payment storage p = payments[paymentId];
        EscrowTerms storage t = escrowTerms[paymentId];
        uint256 salt = t.receiverAuthorizer == address(0)
            ? uint256(paymentId)
            : uint256(keccak256(abi.encode(SALT_BINDING_TYPEHASH, t.receiverAuthorizer, address(0), uint256(paymentId))));
        return IAuthCaptureEscrow.PaymentInfo({
            operator: t.operator,
            payer: address(this),
            receiver: p.seller,
            token: address(usdc),
            maxAmount: SafeCast.toUint120(p.amount),
            preApprovalExpiry: SafeCast.toUint48(p.validBefore),
            authorizationExpiry: t.authorizationExpiry,
            refundExpiry: t.refundExpiry,
            minFeeBps: 0,
            maxFeeBps: 0,
            feeReceiver: address(0),
            salt: salt
        });
    }

    /// @dev Whether the payment's authorisation was used: the USDC nonce for `exact`, the escrow's
    ///      collected flag for auth-capture.
    function _collected(bytes32 paymentId) private view returns (bool) {
        if (escrowTerms[paymentId].operator == address(0)) return usdc.authorizationState(address(this), paymentId);
        (bool collected,,) = authCaptureEscrow.paymentState(authCaptureEscrow.getHash(paymentInfo(paymentId)));
        return collected;
    }

    /// @dev SPEC 3.6: push (now, seller); fire when the last 3 blocks are all within breakerWindow.
    function _runBreaker(uint256 taskId, Task storage task, address seller) private {
        BlockEntry[3] storage b = task.lastBlocks;
        b[0] = b[1];
        b[1] = b[2];
        b[2] = BlockEntry(SafeCast.toUint64(block.timestamp), seller);

        uint256 window = config.breakerWindow;
        if (b[0].timestamp == 0 || block.timestamp - b[0].timestamp > window) return;

        if (b[0].seller == seller && b[1].seller == seller) {
            _taskSellers[taskId][seller].allowed = false;
            emit SellerAutoBlocked(taskId, seller);
        } else {
            task.paused = true;
            emit AutoPaused(taskId);
            if (
                _lastAutoPauseAt != 0 && _lastAutoPauseTask != taskId && block.timestamp - _lastAutoPauseAt <= window
            ) {
                frozen = true;
                emit VaultAutoFrozen();
            }
            _lastAutoPauseTask = taskId;
            _lastAutoPauseAt = block.timestamp;
        }
        delete task.lastBlocks;
    }

    function _addTaskSeller(
        uint256 taskId,
        address seller,
        bytes32 originHash,
        string calldata origin,
        uint256 maxPrice,
        uint16 tolBps
    ) private {
        // Called once per seller from createTask: any bad seller must reject the whole task.
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (seller == address(0)) revert InvalidAddress();
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (originHash == bytes32(0) || originHash != keccak256(bytes(origin))) revert OriginHashMismatch();
        TaskSeller storage ts = _taskSellers[taskId][seller];
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (ts.originHash != bytes32(0)) revert DuplicateSeller();
        ts.allowed = true;
        ts.originHash = originHash;
        ts.maxPrice = maxPrice;
        ts.tolBps = tolBps;
        emit TaskSellerAdded(taskId, seller, originHash, origin, maxPrice, tolBps);
    }

    function _addAgent(address key) private {
        if (key == address(0)) revert InvalidAddress();
        uint256 agentId = ++agentCount;
        agentKeyOf[agentId] = key;
        emit AgentAdded(agentId, key);
    }

    function _existingTask(uint256 taskId) private view returns (Task storage task) {
        task = tasks[taskId];
        if (task.expiry == 0) revert UnknownTask();
    }

    function _freeBalance() private view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(this));
        return balance > totalReserved ? balance - totalReserved : 0;
    }
}
