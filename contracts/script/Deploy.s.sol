// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {QuvaVault} from "../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../src/QuvaVaultFactory.sol";

/// Deploys the QuvaVault implementation, then the factory that clones it for the token in TUSD8_ADDRESS.
/// The sender comes from the command line, so no key is read from .env:
///   Aevum: forge script script/Deploy.s.sol --rpc-url aevum --account <keystore> --broadcast --legacy
///   Fork:  forge script script/Deploy.s.sol --rpc-url aevum_local --unlocked --sender <address> --broadcast --legacy
contract Deploy is Script {
    function run() external {
        address token = vm.envAddress("TUSD8_ADDRESS");

        vm.startBroadcast();
        QuvaVault implementation = new QuvaVault();
        QuvaVaultFactory factory = new QuvaVaultFactory(token, address(implementation));
        vm.stopBroadcast();

        console.log("implementation", address(implementation));
        console.log("factory", address(factory));
        console.log("block", block.number);
    }
}
