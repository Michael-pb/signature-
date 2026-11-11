// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {SignatureVault} from "../SignatureVault.sol";

/// @notice Test-only clone deployer. This is not the production factory.
contract VaultCloneHarness {
    address public lastClone;

    function clone(address implementation) external returns (address instance) {
        instance = Clones.clone(implementation);
        lastClone = instance;
    }
}

/// @notice Test-only. Pushes native currency into a vault that has no receive
///         function, in the same transaction, the way a forced transfer does.
contract ForceFeeder {
    constructor(address payable target) payable {
        selfdestruct(target);
    }
}

/// @notice Test owner or payout target that refuses native currency.
contract NonPayableActor {
    error Rejected();

    function depositTo(SignatureVault vault) external payable {
        vault.deposit{value: msg.value}();
    }

    function withdrawFrom(SignatureVault vault, uint256 amount) external {
        vault.withdraw(amount);
    }

    receive() external payable {
        revert Rejected();
    }
}

/// @notice Test account that tries to call the vault again while receiving OKB.
contract ReentrantActor {
    SignatureVault public vault;
    bool public attackClaim;
    uint256 public attackAmount;
    bool public innerSucceeded;
    bytes public failure;

    function setVault(SignatureVault vault_) external {
        vault = vault_;
    }

    function setAttack(bool claimAttack, uint256 amount) external {
        attackClaim = claimAttack;
        attackAmount = amount;
    }

    function depositTo() external payable {
        vault.deposit{value: msg.value}();
    }

    function withdrawFrom(uint256 amount) external {
        vault.withdraw(amount);
    }

    function claimToSelf() external {
        vault.claim(payable(address(this)));
    }

    receive() external payable {
        bytes memory callData = attackClaim
            ? abi.encodeCall(SignatureVault.claim, (payable(address(this))))
            : abi.encodeCall(SignatureVault.withdraw, (attackAmount));
        (bool ok, bytes memory reason) = address(vault).call(callData);
        innerSucceeded = ok;
        if (!ok) failure = reason;
    }
}
