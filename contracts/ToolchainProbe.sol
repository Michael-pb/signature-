// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title ToolchainProbe
/// @notice Proves Hardhat, Solidity 0.8.34, and OpenZeppelin compile together.
///         This is not the SIGNATURE vault. It holds no assets and has no beneficiary.
contract ToolchainProbe is Ownable {
    string public message;

    event MessageUpdated(string previousMessage, string nextMessage);

    constructor(string memory initialMessage) Ownable(msg.sender) {
        message = initialMessage;
    }

    function setMessage(string calldata nextMessage) external onlyOwner {
        string memory previousMessage = message;
        message = nextMessage;
        emit MessageUpdated(previousMessage, nextMessage);
    }
}
