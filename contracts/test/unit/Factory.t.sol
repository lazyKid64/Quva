// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {BaseTest} from "../BaseTest.sol";
import {QuvaVault} from "../../src/QuvaVault.sol";
import {QuvaVaultFactory} from "../../src/QuvaVaultFactory.sol";
import {IQuvaVault} from "../../src/interfaces/IQuvaVault.sol";

contract FactoryTest is BaseTest {
    event VaultCreated(address indexed owner, address indexed vault);

    function test_createVault_setsOwnerUsdcAgentAndConfig() public view {
        assertEq(vault.owner(), owner);
        assertEq(address(vault.usdc()), address(usdc));
        assertEq(vault.agentCount(), 1);
        assertEq(vault.agentKeyOf(AGENT_ID), agent);
        (uint256 cap, uint256 threshold, uint256 mpm, uint256 blocks, uint256 window) = vault.config();
        assertEq(cap, DAILY_CAP);
        assertEq(threshold, THRESHOLD);
        assertEq(mpm, MAX_PER_MINUTE);
        assertEq(blocks, 3);
        assertEq(window, WINDOW);
        assertEq(factory.nonce(owner), 1);
        assertEq(factory.implementation(), address(implementation));
        assertEq(factory.usdc(), address(usdc));
    }

    function test_createVault_deterministicAddressAndEvent() public {
        bytes32 salt = keccak256(abi.encode(stranger, uint256(0)));
        address predicted = Clones.predictDeterministicAddress(address(implementation), salt, address(factory));
        vm.expectEmit(true, true, false, false, address(factory));
        emit VaultCreated(stranger, predicted);
        vm.prank(stranger);
        address created = factory.createVault(agent, _config());
        assertEq(created, predicted);
        assertEq(QuvaVault(created).owner(), stranger);

        // Second vault for the same owner uses the next nonce.
        vm.prank(stranger);
        address second = factory.createVault(agent, _config());
        assertTrue(second != created);
        assertEq(factory.nonce(stranger), 2);
    }

    function test_implementation_cannotBeInitialized() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        implementation.initialize(owner, address(usdc), agent, _config());
    }

    function test_clone_cannotBeReinitialized() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        vault.initialize(stranger, address(usdc), stranger, _config());
    }

    function test_createVault_rejectsBadConfig() public {
        IQuvaVault.Config memory cfg = _config();
        cfg.breakerBlocks = 4;
        vm.expectRevert(IQuvaVault.InvalidConfig.selector);
        factory.createVault(agent, cfg);

        cfg = _config();
        cfg.breakerWindow = 0;
        vm.expectRevert(IQuvaVault.InvalidConfig.selector);
        factory.createVault(agent, cfg);
    }

    function test_createVault_rejectsZeroAgent() public {
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        factory.createVault(address(0), _config());
    }

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(QuvaVaultFactory.InvalidAddress.selector);
        new QuvaVaultFactory(address(0), address(implementation));
        vm.expectRevert(QuvaVaultFactory.InvalidAddress.selector);
        new QuvaVaultFactory(address(usdc), address(0));
    }

    function test_initialize_rejectsZeroOwnerOrUsdc() public {
        QuvaVault fresh = QuvaVault(Clones.clone(address(implementation)));
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        fresh.initialize(address(0), address(usdc), agent, _config());
        vm.expectRevert(IQuvaVault.InvalidAddress.selector);
        fresh.initialize(owner, address(0), agent, _config());
    }
}
