// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Types, events and errors of QuvaVault (SPEC section 3).
interface IQuvaVault {
    // ---------------------------------------------------------------- enums

    enum Outcome {
        Authorized,
        NeedsApproval,
        Blocked
    }

    enum PaymentStatus {
        None,
        Open,
        Settled,
        Released,
        Escrowed,
        Returned
    }

    enum ApprovalStatus {
        None,
        Pending,
        Granted,
        Used,
        Rejected
    }

    enum ChangeStatus {
        None,
        Pending,
        Done,
        Cancelled
    }

    enum ChangeKey {
        DAILY_CAP,
        DEFAULT_THRESHOLD,
        DEFAULT_MAX_PER_MINUTE,
        UNBLOCK_SELLER,
        ADD_AGENT
    }

    // -------------------------------------------------------------- structs

    struct Config {
        uint256 dailyCap;
        uint256 defaultApprovalThreshold;
        uint256 defaultMaxPerMinute;
        uint256 breakerBlocks;
        uint256 breakerWindow;
    }

    struct BlockEntry {
        uint64 timestamp;
        address seller;
    }

    struct Task {
        uint256 agentId;
        uint256 budget;
        uint256 spent;
        uint256 reserved;
        uint64 expiry;
        uint256 approvalThreshold;
        uint256 maxPerMinute;
        bool paused;
        bool closed;
        uint64 minuteStart;
        uint256 minuteCount;
        BlockEntry[3] lastBlocks;
    }

    struct TaskSeller {
        bool allowed;
        bytes32 originHash;
        uint256 maxPrice;
        uint16 tolBps;
    }

    struct TaskParams {
        string name;
        uint256 agentId;
        uint256 budget;
        uint64 expiry;
        uint256 approvalThreshold;
        uint256 maxPerMinute;
        address[] sellers;
        bytes32[] originHashes;
        string[] origins;
        uint256[] maxPrices;
        uint16[] tolBps;
    }

    struct Payment {
        uint256 taskId;
        address seller;
        uint256 amount;
        uint64 validBefore;
        uint64 dayIndex;
        PaymentStatus status;
    }

    /// @dev Auth-capture terms of a payment (SPEC 11). operator == address(0) means an `exact` payment.
    ///      receiverAuthorizer is the x402 `extra.receiverAuthorizer`: it only changes how the salt is derived
    ///      (x402 salt binding), never where money can go.
    struct EscrowTerms {
        address operator;
        uint48 authorizationExpiry;
        uint48 refundExpiry;
        address receiverAuthorizer;
    }

    struct Approval {
        uint256 taskId;
        address seller;
        uint256 maxAmount;
        bytes32 resourceHash;
        uint64 expiresAt;
        ApprovalStatus status;
    }

    struct Change {
        ChangeKey key;
        uint256 value;
        uint64 executeAfter;
        ChangeStatus status;
    }

    // --------------------------------------------------------------- events

    event TaskCreated(
        uint256 indexed taskId,
        string name,
        uint256 indexed agentId,
        uint256 budget,
        uint64 expiry,
        uint256 approvalThreshold,
        uint256 maxPerMinute
    );
    event TaskSellerAdded(
        uint256 indexed taskId, address indexed seller, bytes32 originHash, string origin, uint256 maxPrice, uint16 tolBps
    );
    event TaskLowered(uint256 indexed taskId, uint256 budget, uint256 approvalThreshold, uint256 maxPerMinute);
    event TaskClosed(uint256 indexed taskId);
    event TaskPaused(uint256 indexed taskId);
    event TaskSellerRemoved(uint256 indexed taskId, address indexed seller);
    event TaskSellerPriceLowered(uint256 indexed taskId, address indexed seller, uint256 maxPrice);
    event TaskSellerReallowed(uint256 indexed taskId, address indexed seller);

    event PaymentAuthorized(
        bytes32 indexed paymentId,
        uint256 indexed taskId,
        address indexed seller,
        uint256 amount,
        bytes32 resourceHash,
        uint256 validBefore
    );
    event PaymentBlocked(uint256 indexed taskId, address indexed seller, uint256 amount, uint8 code);
    event ApprovalRequested(
        bytes32 indexed requestId,
        uint256 indexed taskId,
        address indexed seller,
        uint256 amount,
        bytes32 resourceHash,
        uint8 reasonMask,
        uint64 expiresAt
    );
    event ApprovalGranted(bytes32 indexed requestId);
    event ApprovalRejected(bytes32 indexed requestId);
    event PaymentSettled(bytes32 indexed paymentId);
    event PaymentReleased(bytes32 indexed paymentId);

    event CaptureOperatorSet(address indexed seller, address operator);
    event PaymentEscrowTerms(
        bytes32 indexed paymentId,
        address operator,
        uint48 authorizationExpiry,
        uint48 refundExpiry,
        bytes32 paymentInfoHash
    );
    event PaymentEscrowed(bytes32 indexed paymentId);
    event PaymentReclaimed(bytes32 indexed paymentId, uint256 returned);

    event AutoPaused(uint256 indexed taskId);
    event SellerAutoBlocked(uint256 indexed taskId, address indexed seller);
    event VaultAutoFrozen();
    event Frozen();
    event Unfrozen();
    event TaskUnpaused(uint256 indexed taskId);

    event ChangeProposed(uint256 indexed changeId, ChangeKey key, uint256 value, uint64 executeAfter);
    event ChangeExecuted(uint256 indexed changeId);
    event ChangeCancelled(uint256 indexed changeId);
    event RuleTightened(ChangeKey key, uint256 value);
    event SellerBlocked(address indexed seller);

    event AgentAdded(uint256 indexed agentId, address key);
    event AgentRotated(uint256 indexed agentId, address oldKey, address newKey);

    event DisputeFlagged(bytes32 indexed paymentId, bytes32 evidenceHash);
    event DisputeConfirmed(bytes32 indexed paymentId, address indexed seller);

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);

    // --------------------------------------------------------------- errors

    error NotTaskAgent();
    error InvalidValidBefore();
    error LoosensRule();
    error InvalidConfig();
    error InvalidAddress();
    error UnknownAgent();
    error UnknownTask();
    error InvalidTaskParams();
    error OriginHashMismatch();
    error DuplicateSeller();
    error SellerNotOnTask();
    error SellerNotAutoBlocked();
    error AboveGlobalLimit();
    error BudgetBelowCommitted();
    error ApprovalNotPending();
    error ApprovalExpired();
    error UnknownPayment();
    error PaymentNotOpen();
    error NonceNotUsed();
    error NonceAlreadyUsed();
    error NotExpiredYet();
    error ChangeNotPending();
    error ChangeNotDue();
    error InsufficientFreeBalance();
    error DisputeNotFlagged();
    error DisputeAlreadyConfirmed();
    error RenounceDisabled();
    error EscrowNotConfigured();
    error InvalidEscrowTerms();
    error PaymentNotEscrowed();
}
