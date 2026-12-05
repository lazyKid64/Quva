// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {QuvaVault} from "../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../src/QuvaVaultFactory.sol";

/// Deploys the QuvaVault implementation (with the commerce-payments escrow and ERC-3009 collector it trusts,
/// see docs/AUTH_CAPTURE.md), then the factory that clones it.
/// forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast
contract Deploy is Script {
    function run() external {
        address usdc = vm.envAddress("USDC_ADDRESS");
        address escrow = vm.envAddress("AUTH_CAPTURE_ESCROW");
        address collector = vm.envAddress("ERC3009_COLLECTOR");
        uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");

        vm.startBroadcast(key);
        QuvaVault implementation = new QuvaVault(escrow, collector);
        QuvaVaultFactory factory = new QuvaVaultFactory(usdc, address(implementation));
        vm.stopBroadcast();

        console.log("implementation", address(implementation));
        console.log("factory", address(factory));
        console.log("block", block.number);
    }
}
