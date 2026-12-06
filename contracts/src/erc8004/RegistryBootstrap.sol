// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";

/// @notice First implementation behind the Identity Registry proxy. It only sets the owner, who then upgrades to
///         IdentityRegistryUpgradeable and calls its initialize() (reinitializer(2), onlyOwner). This is the
///         reference repo's own deploy order (its MinimalUUPS), with the owner passed in instead of hard-coded.
contract RegistryBootstrap is OwnableUpgradeable, UUPSUpgradeable {
    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address owner_) external initializer {
        __Ownable_init(owner_);
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}
}
