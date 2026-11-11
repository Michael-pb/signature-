// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {SignatureVault} from "./SignatureVault.sol";

/// @title SignatureVaultFactory
/// @notice Creates one SignatureVault clone per call. A missed check-in is not
///         a finding of death. This contract cannot withdraw vault funds,
///         replace the implementation, or initialize a clone in a later transaction.
contract SignatureVaultFactory {
    address public immutable implementation;

    mapping(address => address[]) private vaultsByOwner;

    event VaultCreated(
        address indexed owner,
        address indexed vault,
        address beneficiary,
        uint256 inactivityPeriod,
        uint256 gracePeriod,
        uint256 initialDeposit
    );

    error UnexpectedFactoryBalance(uint256 expected, uint256 actual);

    constructor() {
        implementation = address(new SignatureVault());
    }

    /// @notice Clone, initialize, and optionally fund in one transaction.
    ///         `msg.sender` is the vault owner. A zero deposit skips `fundInitial`.
    function createVault(
        address beneficiary,
        uint256 inactivityPeriod,
        uint256 gracePeriod
    ) external payable returns (address vault) {
        uint256 priorBalance = address(this).balance - msg.value;

        vault = Clones.clone(implementation);
        SignatureVault clone = SignatureVault(payable(vault));
        clone.initialize(
            msg.sender,
            beneficiary,
            inactivityPeriod,
            gracePeriod
        );
        if (msg.value > 0) {
            clone.fundInitial{value: msg.value}();
        }

        if (address(this).balance != priorBalance) {
            revert UnexpectedFactoryBalance(
                priorBalance,
                address(this).balance
            );
        }

        vaultsByOwner[msg.sender].push(vault);
        emit VaultCreated(
            msg.sender,
            vault,
            beneficiary,
            inactivityPeriod,
            gracePeriod,
            msg.value
        );
    }

    function getVaults(address owner) external view returns (address[] memory) {
        return vaultsByOwner[owner];
    }
}
