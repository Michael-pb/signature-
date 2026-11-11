// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Test} from "forge-std/Test.sol";
import {ToolchainProbe} from "./ToolchainProbe.sol";

contract ToolchainProbeTest is Test {
    ToolchainProbe internal probe;

    function setUp() public {
        probe = new ToolchainProbe("toolchain-ok");
    }

    function test_InitialMessage() public view {
        assertEq(probe.message(), "toolchain-ok");
        assertEq(probe.owner(), address(this));
    }

    function test_OwnerCanUpdateMessage() public {
        probe.setMessage("updated");
        assertEq(probe.message(), "updated");
    }

    function test_StrangerCannotUpdateMessage() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert();
        probe.setMessage("nope");
    }
}
