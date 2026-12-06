// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Throwaway spike: an ERC-1271 payer that approves exact digests chosen by its owner.
contract SpikeSigner {
    address public immutable owner;
    mapping(bytes32 => bool) public approved;

    error NotOwner();

    constructor() {
        owner = msg.sender;
    }

    function approveDigest(bytes32 digest) external {
        if (msg.sender != owner) revert NotOwner();
        approved[digest] = true;
    }

    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        return approved[hash] ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function sweep(address token) external {
        if (msg.sender != owner) revert NotOwner();
        IERC20(token).transfer(owner, IERC20(token).balanceOf(address(this)));
    }
}
