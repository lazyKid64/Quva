// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {RegistryBootstrap} from "../src/erc8004/RegistryBootstrap.sol";
import {IdentityRegistryUpgradeable} from "../src/erc8004/IdentityRegistryUpgradeable.sol";

/// Deploys the ERC-8004 reference Identity Registry behind a UUPS proxy (SPEC 12). Four transactions.
///   Aevum: forge script script/DeployIdentityRegistry.s.sol --rpc-url aevum --account <keystore> --broadcast --legacy
///   Fork:  forge script script/DeployIdentityRegistry.s.sol --rpc-url aevum_local --unlocked --sender <address> --broadcast --legacy
/// Put the printed registry address in .env as ERC8004_REGISTRY.
contract DeployIdentityRegistry is Script {
    function run() external {
        vm.startBroadcast();
        address bootstrap = address(new RegistryBootstrap());
        ERC1967Proxy proxy = new ERC1967Proxy(bootstrap, abi.encodeCall(RegistryBootstrap.initialize, (msg.sender)));
        address implementation = address(new IdentityRegistryUpgradeable());
        RegistryBootstrap(address(proxy)).upgradeToAndCall(
            implementation, abi.encodeCall(IdentityRegistryUpgradeable.initialize, ())
        );
        vm.stopBroadcast();

        console.log("registry", address(proxy));
        console.log("implementation", implementation);
        console.log("version", IdentityRegistryUpgradeable(address(proxy)).getVersion());
    }
}
