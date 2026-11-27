// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title SignatureVault
/// @notice One owner's inactivity vault for native OKB. A missed check-in is
///         not a finding of death. Deadlines change the status only; funds move
///         only when the owner sends a transaction, or when anyone triggers
///         automatic delivery to the beneficiary after the grace deadline.
/// @dev Designed as an OpenZeppelin minimal-proxy clone. The implementation is
///      locked in the constructor. A clone is initialized once, and the caller
///      of `initialize` becomes the only address allowed to send `fundInitial`.
///      The production factory must clone and initialize in the same transaction.
contract SignatureVault is Initializable, ReentrancyGuard {
    enum Status {
        Active,
        Grace,
        Claimable
    }

    uint256 public constant MIN_INACTIVITY_PERIOD = 600;
    uint256 public constant MIN_GRACE_PERIOD = 300;
    uint256 public constant MAX_PERIOD = 315_360_000;

    address public owner;
    address public beneficiary;
    address public factory;
    uint256 public inactivityPeriod;
    uint256 public gracePeriod;
    uint256 public lastCheckIn;
    uint256 public createdAt;
    bool public initialFunded;

    event Deposited(address indexed depositor, uint256 amount);
    event CheckedIn(address indexed owner, uint256 lastCheckIn);
    event Withdrawn(address indexed owner, uint256 amount);
    event BeneficiaryUpdated(
        address indexed previousBeneficiary,
        address indexed newBeneficiary
    );
    event InheritanceDelivered(
        address indexed triggeredBy,
        address indexed beneficiary,
        uint256 amount
    );

    error InvalidOwner();
    error InvalidBeneficiary();
    error InactivityPeriodOutOfRange(uint256 period);
    error GracePeriodOutOfRange(uint256 period);
    error NotOwner();
    error NotFactory();
    error NotActive();
    error NotActiveOrGrace();
    error NotClaimable();
    error ZeroValue();
    error EmptyVault();
    error InsufficientBalance(uint256 available, uint256 requested);
    error TransferFailed();
    error AlreadyFunded();

    constructor() {
        _disableInitializers();
    }

    /// @notice Configure a fresh clone. `msg.sender` is stored as `factory`.
    ///         There is no later way to change that address.
    function initialize(
        address owner_,
        address beneficiary_,
        uint256 inactivityPeriod_,
        uint256 gracePeriod_
    ) external initializer {
        if (owner_ == address(0) || owner_ == address(this)) revert InvalidOwner();
        if (
            beneficiary_ == address(0) ||
            beneficiary_ == owner_ ||
            beneficiary_ == address(this)
        ) {
            revert InvalidBeneficiary();
        }
        if (
            inactivityPeriod_ < MIN_INACTIVITY_PERIOD ||
            inactivityPeriod_ > MAX_PERIOD
        ) {
            revert InactivityPeriodOutOfRange(inactivityPeriod_);
        }
        if (gracePeriod_ < MIN_GRACE_PERIOD || gracePeriod_ > MAX_PERIOD) {
            revert GracePeriodOutOfRange(gracePeriod_);
        }

        owner = owner_;
        beneficiary = beneficiary_;
        inactivityPeriod = inactivityPeriod_;
        gracePeriod = gracePeriod_;
        lastCheckIn = block.timestamp;
        createdAt = block.timestamp;
        factory = msg.sender;
    }

    function checkInDeadline() public view returns (uint256) {
        return lastCheckIn + inactivityPeriod;
    }

    function graceDeadline() public view returns (uint256) {
        return checkInDeadline() + gracePeriod;
    }

    /// @notice Active through the check-in deadline, Grace through the grace
    ///         deadline, and Claimable only after that second.
    function status() public view returns (Status) {
        if (block.timestamp <= checkInDeadline()) {
            return Status.Active;
        }
        if (block.timestamp <= graceDeadline()) {
            return Status.Grace;
        }
        return Status.Claimable;
    }

    function deposit() external payable nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (msg.value == 0) revert ZeroValue();
        if (block.timestamp > graceDeadline()) revert NotActiveOrGrace();

        lastCheckIn = block.timestamp;
        emit Deposited(owner, msg.value);
    }

    function checkIn() external nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (block.timestamp > graceDeadline()) revert NotActiveOrGrace();

        lastCheckIn = block.timestamp;
        emit CheckedIn(owner, lastCheckIn);
    }

    function withdraw(uint256 amount) external nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (block.timestamp > graceDeadline()) revert NotActiveOrGrace();
        if (amount == 0) revert ZeroValue();

        uint256 available = address(this).balance;
        if (amount > available) {
            revert InsufficientBalance(available, amount);
        }

        lastCheckIn = block.timestamp;
        emit Withdrawn(owner, amount);

        (bool ok, ) = owner.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function setBeneficiary(address newBeneficiary) external nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (status() != Status.Active) revert NotActive();
        if (
            newBeneficiary == address(0) ||
            newBeneficiary == owner ||
            newBeneficiary == address(this)
        ) {
            revert InvalidBeneficiary();
        }

        address previousBeneficiary = beneficiary;
        beneficiary = newBeneficiary;
        lastCheckIn = block.timestamp;
        emit BeneficiaryUpdated(previousBeneficiary, newBeneficiary);
    }

    /// @notice Deliver this clone's full balance to the stored `beneficiary`.
    ///         Permissionless: anyone (a keeper, the beneficiary, the owner, or
    ///         any third party) may trigger delivery once the vault is
    ///         Claimable, but the caller can never choose or redirect the
    ///         recipient — funds always go to `beneficiary`. The caller pays
    ///         the gas; the beneficiary pays nothing. Later forced OKB can be
    ///         delivered again the same way. There is no admin rescue.
    function executeClaim() external nonReentrant {
        if (status() != Status.Claimable) revert NotClaimable();

        uint256 amount = address(this).balance;
        if (amount == 0) revert EmptyVault();

        address recipient = beneficiary;

        emit InheritanceDelivered(msg.sender, recipient, amount);

        (bool ok, ) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice First deposit from the factory. Does not move `lastCheckIn`.
    ///         `Deposited.depositor` is the vault owner, not the factory.
    function fundInitial() external payable nonReentrant {
        if (msg.sender != factory) revert NotFactory();
        if (initialFunded) revert AlreadyFunded();
        if (msg.value == 0) revert ZeroValue();

        initialFunded = true;
        emit Deposited(owner, msg.value);
    }
}
