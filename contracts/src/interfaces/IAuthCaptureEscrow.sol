// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The parts of base/commerce-payments AuthCaptureEscrow (v1.1) that QuvaVault uses.
///         PaymentInfo matches AuthCaptureEscrow.PaymentInfo field for field; see docs/AUTH_CAPTURE.md.
interface IAuthCaptureEscrow {
    struct PaymentInfo {
        address operator;
        address payer;
        address receiver;
        address token;
        uint120 maxAmount;
        uint48 preApprovalExpiry;
        uint48 authorizationExpiry;
        uint48 refundExpiry;
        uint16 minFeeBps;
        uint16 maxFeeBps;
        address feeReceiver;
        uint256 salt;
    }

    function getHash(PaymentInfo calldata paymentInfo) external view returns (bytes32);

    function paymentState(bytes32 paymentInfoHash)
        external
        view
        returns (bool hasCollectedPayment, uint120 capturableAmount, uint120 refundableAmount);

    /// @dev Payer only, from authorizationExpiry; returns the escrowed amount to the payer.
    function reclaim(PaymentInfo calldata paymentInfo) external;
}
