// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {SpikeSigner} from "./SpikeSigner.sol";

contract DeploySpikeSigner is Script {
    function run() external {
        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        SpikeSigner signer = new SpikeSigner();
        vm.stopBroadcast();
        console.log("SpikeSigner:", address(signer));
    }
}
