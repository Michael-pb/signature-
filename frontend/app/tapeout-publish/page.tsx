"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import {
  useAccount,
  useChainId,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import {
  type Address,
  formatEther,
  formatUnits,
  parseEventLogs,
  encodeFunctionData,
} from "viem";

import {
  xLayerMainnet,
  MAINNET_CONTRACTS,
  PUBLICATION_CONSTANTS,
  isMainnetChainId,
  mainnetPublicClient,
  bemAbi,
  transistorsAbi,
  processorAbi,
} from "../../lib/xlayer-mainnet";
import { shortenAddress } from "../../lib/utils";
import { useIsMounted } from "../../lib/hooks/use-is-mounted";

import {
  type ActiveTxTracker,
  type TxControllerStatus,
  persistTxTracker,
  loadPersistedTxTracker,
  clearPersistedTxTracker,
  validateMintLog,
  validateBurnLog,
  validateCircuitMintLog,
  reconcileTransactionOnChain,
  fetchActualNonce,
  validateReplacementTx,
} from "../../lib/tapeout/tx-controller.ts";
import {
  recoverWorkflowState,
  type RecoveredWorkflowState,
} from "../../lib/tapeout/recovery";
import {
  runCompletePostPublicationVerification,
  type VerificationState,
  type ParityVectorResult,
} from "../../lib/tapeout/post-publication-verifier";
import {
  runStepPreflight,
  runStep4Preflight,
  type PreflightResult,
  type Tx4PreflightResult,
} from "../../lib/tapeout/preflight";
import { buildStatusNetlist } from "../../lib/tapeout/netlist.ts";

// Step Enumeration
export enum PublishStep {
  ApproveBem = 1,
  MintNand = 2,
  AuthorizeOperator = 3,
  PublishCircuit = 4,
  VerifiedComplete = 5,
}

export default function TapeOutPublishPage() {
  const mounted = useIsMounted();
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { switchChain } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();

  // Active network flags
  const isMainnet = isMainnetChainId(chainId);

  // Workflow State Machine
  const [step, setStep] = useState<PublishStep>(PublishStep.ApproveBem);
  const [isInitializing, setIsInitializing] = useState(true);
  const [isRecoveryPaused, setIsRecoveryPaused] = useState(false);
  const [recoveryReason, setRecoveryReason] = useState<string | null>(null);

  // Balances & On-Chain State
  const [okbBalance, setOkbBalance] = useState<bigint>(0n);
  const [bemBalance, setBemBalance] = useState<bigint>(0n);
  const [bemAllowance, setBemAllowance] = useState<bigint>(0n);
  const [nandBalance, setNandBalance] = useState<bigint>(0n);
  const [isOperatorApproved, setIsOperatorApproved] = useState<boolean>(false);
  const [processorBalance, setProcessorBalance] = useState<bigint>(0n);

  // Preflight States for Steps 1..4
  const [preflight1, setPreflight1] = useState<PreflightResult | null>(null);
  const [preflight2, setPreflight2] = useState<PreflightResult | null>(null);
  const [preflight3, setPreflight3] = useState<PreflightResult | null>(null);
  const [preflight4, setPreflight4] = useState<Tx4PreflightResult | null>(null);

  // C1: Active Transaction Tracker
  const [activeTracker, setActiveTracker] = useState<ActiveTxTracker | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [accountChangeNotice, setAccountChangeNotice] = useState<string | null>(null);
  const [reconciliationNotice, setReconciliationNotice] = useState<string | null>(null);

  // Step 5 Post-Publication State & Parity Verification
  const [confirmedCircuitId, setConfirmedCircuitId] = useState<bigint | null>(null);
  const [verificationState, setVerificationState] = useState<VerificationState>("PUBLICATION_CONFIRMED");
  const [parityResults, setParityResults] = useState<ParityVectorResult[] | null>(null);
  const [verificationError, setVerificationError] = useState<string | null>(null);

  // Revocation Action State
  const [isRevoking, setIsRevoking] = useState(false);
  const [revocationSuccess, setRevocationSuccess] = useState(false);

  // Synchronous submission mutex to block rapid double-clicks (C1)
  const isSubmittingRef = useRef<boolean>(false);
  // Session flag acknowledging user verified workflow progression
  const sessionVerifiedWorkflowRef = useRef<boolean>(false);
  const lastActiveAddressRef = useRef<Address | undefined>(address);
  const activeTrackerRef = useRef<ActiveTxTracker | null>(activeTracker);
  activeTrackerRef.current = activeTracker;

  /**
   * Refetches all live on-chain balances and state from X Layer Mainnet.
   */
  const refreshLiveState = useCallback(async (targetAddress?: Address) => {
    const userAddr = targetAddress ?? address;
    if (!userAddr) return null;

    try {
      const client = mainnetPublicClient;
      const [
        okb,
        bem,
        allowance,
        nand,
        operator,
        procBal,
      ] = await Promise.all([
        client.getBalance({ address: userAddr }),
        client.readContract({
          address: MAINNET_CONTRACTS.BEM_TOKEN,
          abi: bemAbi,
          functionName: "balanceOf",
          args: [userAddr],
        }),
        client.readContract({
          address: MAINNET_CONTRACTS.BEM_TOKEN,
          abi: bemAbi,
          functionName: "allowance",
          args: [userAddr, MAINNET_CONTRACTS.TRANSISTOR_PROXY],
        }),
        client.readContract({
          address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
          abi: transistorsAbi,
          functionName: "balanceOf",
          args: [userAddr, PUBLICATION_CONSTANTS.NAND_TOKEN_ID],
        }),
        client.readContract({
          address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
          abi: transistorsAbi,
          functionName: "isApprovedForAll",
          args: [userAddr, MAINNET_CONTRACTS.LINGXI_PROCESSOR],
        }),
        client.readContract({
          address: MAINNET_CONTRACTS.LINGXI_PROCESSOR,
          abi: processorAbi,
          functionName: "balanceOf",
          args: [userAddr],
        }),
      ]);

      setOkbBalance(okb);
      setBemBalance(bem);
      setBemAllowance(allowance);
      setNandBalance(nand);
      setIsOperatorApproved(operator);
      setProcessorBalance(procBal);

      return { okb, bem, allowance, nand, operator, procBal };
    } catch (err: unknown) {
      console.error("Failed to query live Mainnet state:", err);
      return null;
    }
  }, [address]);

  /**
   * Triggers Post-Publication Verification (C3).
   */
  const triggerPostPublicationVerification = useCallback(
    async (circuitId: bigint, publisher: Address) => {
      setVerificationState("VERIFICATION_RUNNING");
      setVerificationError(null);

      const result = await runCompletePostPublicationVerification(
        mainnetPublicClient,
        circuitId,
        publisher
      );

      setVerificationState(result.state);
      setParityResults(result.parityResults);
      if (result.error) {
        setVerificationError(result.error);
      }
    },
    []
  );

  /**
   * C2 & H2: Authoritative On-Chain Progress Reconstruction (Recovery Engine).
   */
  const executeRecovery = useCallback(async () => {
    if (!address) {
      setIsInitializing(false);
      return;
    }

    setIsInitializing(true);
    setActionError(null);
    setAccountChangeNotice(null);

    // 1. Check for any in-flight tracker from sessionStorage (recovery hint)
    const persisted = loadPersistedTxTracker();
    if (persisted && persisted.sender.toLowerCase() === address.toLowerCase()) {
      setActiveTracker(persisted);
      // Reconcile transaction on-chain authoritatively
      const recon = await reconcileTransactionOnChain(mainnetPublicClient, persisted);
      if (recon.status === "confirmed") {
        clearPersistedTxTracker();
        setActiveTracker(null);
      } else if (recon.status === "reverted") {
        clearPersistedTxTracker();
        setActiveTracker(null);
        setActionError(`Previous transaction ${persisted.hash} reverted on-chain.`);
      } else if (recon.status === "recovery_paused") {
        setIsRecoveryPaused(true);
        setRecoveryReason(recon.error ?? "Mined state of previous transaction is ambiguous.");
      } else if (recon.status === "rpc_uncertain" || recon.status === "pending") {
        setActiveTracker({ ...persisted, status: recon.status });
      }
    }

    // 2. Authoritatively recover workflow state
    try {
      const recovered = await recoverWorkflowState(mainnetPublicClient, {
        address,
        persistedTracker: persisted,
        hasVerifiedSessionWorkflowHistory: sessionVerifiedWorkflowRef.current,
      });

      setOkbBalance(recovered.onChainBalances.okb);
      setBemBalance(recovered.onChainBalances.bem);
      setBemAllowance(recovered.onChainBalances.allowance);
      setNandBalance(recovered.onChainBalances.nand);
      setIsOperatorApproved(recovered.onChainBalances.operator);
      setProcessorBalance(recovered.onChainBalances.procBal);

      setStep(recovered.step as PublishStep);
      setIsRecoveryPaused(recovered.isRecoveryPaused);
      setRecoveryReason(recovered.recoveryReason);

      if (recovered.confirmedCircuitId !== null) {
        setConfirmedCircuitId(recovered.confirmedCircuitId);
        if (recovered.needsParityVerification) {
          triggerPostPublicationVerification(recovered.confirmedCircuitId, address);
        }
      }
    } catch (recErr: any) {
      setIsRecoveryPaused(true);
      setRecoveryReason(`On-chain recovery query failed: ${recErr?.message ?? "RPC connection error"}`);
    } finally {
      setIsInitializing(false);
    }
  }, [address, triggerPostPublicationVerification]);

  // Initial recovery trigger on mount or address connect
  useEffect(() => {
    executeRecovery();
  }, [executeRecovery]);

  /**
   * C1: Monitor address changes without dropping pending transaction monitoring.
   */
  useEffect(() => {
    if (address !== lastActiveAddressRef.current) {
      const currentPending = activeTrackerRef.current;
      if (currentPending && currentPending.status !== "idle") {
        setAccountChangeNotice(
          `Wallet account changed to ${address ? shortenAddress(address) : "disconnected"}. Pending transaction ${currentPending.hash.slice(0, 10)}... for ${shortenAddress(currentPending.sender)} is still in-flight on Mainnet. New write actions are disabled until resolved.`
        );
      }
      lastActiveAddressRef.current = address;
    }
  }, [address]);

  /**
   * H1: Run Preflight for Current Step.
   */
  useEffect(() => {
    if (!address || !isMainnet || isInitializing) return;

    let isSubscribed = true;

    async function evaluatePreflight() {
      if (step === PublishStep.ApproveBem) {
        const res = await runStepPreflight(mainnetPublicClient, 1, address!, chainId);
        if (isSubscribed) setPreflight1(res);
      } else if (step === PublishStep.MintNand) {
        const res = await runStepPreflight(mainnetPublicClient, 2, address!, chainId);
        if (isSubscribed) setPreflight2(res);
      } else if (step === PublishStep.AuthorizeOperator) {
        const res = await runStepPreflight(mainnetPublicClient, 3, address!, chainId);
        if (isSubscribed) setPreflight3(res);
      } else if (step === PublishStep.PublishCircuit) {
        const res = await runStep4Preflight(mainnetPublicClient, address!, chainId);
        if (isSubscribed) setPreflight4(res);
      }
    }

    evaluatePreflight();
    return () => {
      isSubscribed = false;
    };
  }, [step, address, chainId, isMainnet, isInitializing, okbBalance, bemBalance, bemAllowance, nandBalance]);

  /**
   * Transaction 1: BEM Allowance Approval.
   */
  const handleApproveBem = async () => {
    if (!address || !isMainnet || isSubmittingRef.current) return;
    if (activeTracker && activeTracker.status !== "idle") return;

    isSubmittingRef.current = true;
    setActionError(null);
    setReconciliationNotice(null);

    const target = MAINNET_CONTRACTS.BEM_TOKEN;
    const calldata = encodeFunctionData({
      abi: bemAbi,
      functionName: "approve",
      args: [MAINNET_CONTRACTS.TRANSISTOR_PROXY, PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE],
    });

    try {
      const hash = await writeContractAsync({
        address: target,
        abi: bemAbi,
        functionName: "approve",
        args: [MAINNET_CONTRACTS.TRANSISTOR_PROXY, PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE],
        chainId: 196,
      });

      // F-01: Immediately persist hash, sender, step, status: "mining", with nonce unconfirmed
      const tracker: ActiveTxTracker = {
        chainId: 196,
        sender: address,
        hash,
        step: PublishStep.ApproveBem,
        submittedAt: Date.now(),
        status: "mining",
        expectedTarget: target,
        expectedCalldata: calldata,
        expectedValue: 0n,
      };
      setActiveTracker(tracker);
      persistTxTracker(tracker);

      // F-01: Retrieve actual nonce from transaction on RPC without guessing
      fetchActualNonce(mainnetPublicClient, hash, 3, 500).then((actualNonce) => {
        if (actualNonce !== null) {
          tracker.nonce = actualNonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);
        }
      });

      let replacementFailed = false;
      const receipt = await mainnetPublicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        onReplaced: (replacement) => {
          tracker.replacedByHash = replacement.transaction.hash;
          tracker.nonce = replacement.transaction.nonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);

          // F-03: Validate replacement transaction matching
          const match = validateReplacementTx(replacement.transaction, {
            sender: address,
            target,
            calldata,
            value: 0n,
            nonce: tracker.nonce,
            chainId: 196,
          });
          if (!match.valid) {
            replacementFailed = true;
            setIsRecoveryPaused(true);
            setRecoveryReason(`REPLACEMENT_MISMATCH: ${match.reason}`);
          }
        },
      });

      if (replacementFailed) {
        clearPersistedTxTracker();
        setActiveTracker(null);
        return;
      }

      if (receipt.status !== "success") {
        throw new Error("Transaction reverted on-chain");
      }

      tracker.status = "reconciling";
      setActiveTracker({ ...tracker });

      const updatedState = await refreshLiveState();
      if (!updatedState) {
        throw new Error("STATE_REFRESH_FAILED: Transaction confirmed but on-chain balance query timed out. Click Re-Scan to reconcile.");
      }

      if (updatedState.allowance >= PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE) {
        clearPersistedTxTracker();
        setActiveTracker(null);
        setStep(PublishStep.MintNand);
      } else {
        setIsRecoveryPaused(true);
        setRecoveryReason("Allowance was not updated to 0.01 BEM on-chain. Reconciliation required.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to execute BEM approval";
      setActionError(msg);
      if (activeTrackerRef.current) {
        const recon = await reconcileTransactionOnChain(mainnetPublicClient, activeTrackerRef.current);
        if (recon.status === "reverted") {
          clearPersistedTxTracker();
          setActiveTracker(null);
        } else if (recon.status === "recovery_paused") {
          setIsRecoveryPaused(true);
          setRecoveryReason(recon.error ?? "Transaction outcome ambiguous.");
        }
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

  /**
   * Transaction 2: Mint 2,257 NAND Transistors (ERC-1155).
   */
  const handleMintNand = async () => {
    if (!address || !isMainnet || isSubmittingRef.current) return;
    if (activeTracker && activeTracker.status !== "idle") return;

    isSubmittingRef.current = true;
    setActionError(null);
    setReconciliationNotice(null);

    const preBalance = nandBalance;
    const target = MAINNET_CONTRACTS.TRANSISTOR_PROXY;
    const calldata = encodeFunctionData({
      abi: transistorsAbi,
      functionName: "mint",
      args: [PUBLICATION_CONSTANTS.NAND_TOKEN_ID, PUBLICATION_CONSTANTS.NAND_GATE_COUNT],
    });

    try {
      const hash = await writeContractAsync({
        address: target,
        abi: transistorsAbi,
        functionName: "mint",
        args: [PUBLICATION_CONSTANTS.NAND_TOKEN_ID, PUBLICATION_CONSTANTS.NAND_GATE_COUNT],
        chainId: 196,
      });

      const tracker: ActiveTxTracker = {
        chainId: 196,
        sender: address,
        hash,
        step: PublishStep.MintNand,
        submittedAt: Date.now(),
        status: "mining",
        expectedTarget: target,
        expectedCalldata: calldata,
        expectedValue: 0n,
      };
      setActiveTracker(tracker);
      persistTxTracker(tracker);

      fetchActualNonce(mainnetPublicClient, hash, 3, 500).then((actualNonce) => {
        if (actualNonce !== null) {
          tracker.nonce = actualNonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);
        }
      });

      let replacementFailed = false;
      const receipt = await mainnetPublicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        onReplaced: (replacement) => {
          tracker.replacedByHash = replacement.transaction.hash;
          tracker.nonce = replacement.transaction.nonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);

          const match = validateReplacementTx(replacement.transaction, {
            sender: address,
            target,
            calldata,
            value: 0n,
            nonce: tracker.nonce,
            chainId: 196,
          });
          if (!match.valid) {
            replacementFailed = true;
            setIsRecoveryPaused(true);
            setRecoveryReason(`REPLACEMENT_MISMATCH: ${match.reason}`);
          }
        },
      });

      if (replacementFailed) {
        clearPersistedTxTracker();
        setActiveTracker(null);
        return;
      }

      if (receipt.status !== "success") {
        throw new Error("Mint transaction reverted on-chain");
      }

      // C4 Event-First Verification: Assert TransferSingle log
      const logs = parseEventLogs({
        abi: transistorsAbi,
        logs: receipt.logs,
        eventName: "TransferSingle",
      });

      const validMint = logs.some((l) => validateMintLog(l, address).valid);
      if (!validMint) {
        throw new Error(
          "EVENT_EVIDENCE_FAILED: Transaction receipt did not contain authentic TransferSingle mint event conforming to proxy, sender, token 0, and amount 2,257."
        );
      }

      sessionVerifiedWorkflowRef.current = true;
      tracker.status = "reconciling";
      setActiveTracker({ ...tracker });

      const updatedState = await refreshLiveState();
      if (!updatedState) {
        throw new Error("STATE_REFRESH_FAILED: Mint transaction confirmed but live balance refresh failed. Click Re-Scan to reconcile.");
      }

      if (updatedState.nand !== preBalance + PUBLICATION_CONSTANTS.NAND_GATE_COUNT) {
        setReconciliationNotice(
          `Mint verified via TransferSingle event. Note: Net balance changed from ${preBalance.toString()} to ${updatedState.nand.toString()} due to external activity.`
        );
      }

      clearPersistedTxTracker();
      setActiveTracker(null);
      setStep(PublishStep.AuthorizeOperator);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to mint NAND transistors";
      setActionError(msg);
      if (activeTrackerRef.current) {
        const recon = await reconcileTransactionOnChain(mainnetPublicClient, activeTrackerRef.current);
        if (recon.status === "reverted") {
          clearPersistedTxTracker();
          setActiveTracker(null);
        } else if (recon.status === "recovery_paused") {
          setIsRecoveryPaused(true);
          setRecoveryReason(recon.error ?? "Mint outcome ambiguous.");
        }
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

  /**
   * Transaction 3: Authorize Processor Operator (ERC-1155 setApprovalForAll).
   */
  const handleAuthorizeOperator = async () => {
    if (!address || !isMainnet || isSubmittingRef.current) return;
    if (activeTracker && activeTracker.status !== "idle") return;

    isSubmittingRef.current = true;
    setActionError(null);
    setReconciliationNotice(null);

    const target = MAINNET_CONTRACTS.TRANSISTOR_PROXY;
    const calldata = encodeFunctionData({
      abi: transistorsAbi,
      functionName: "setApprovalForAll",
      args: [MAINNET_CONTRACTS.LINGXI_PROCESSOR, true],
    });

    try {
      const hash = await writeContractAsync({
        address: target,
        abi: transistorsAbi,
        functionName: "setApprovalForAll",
        args: [MAINNET_CONTRACTS.LINGXI_PROCESSOR, true],
        chainId: 196,
      });

      const tracker: ActiveTxTracker = {
        chainId: 196,
        sender: address,
        hash,
        step: PublishStep.AuthorizeOperator,
        submittedAt: Date.now(),
        status: "mining",
        expectedTarget: target,
        expectedCalldata: calldata,
        expectedValue: 0n,
      };
      setActiveTracker(tracker);
      persistTxTracker(tracker);

      fetchActualNonce(mainnetPublicClient, hash, 3, 500).then((actualNonce) => {
        if (actualNonce !== null) {
          tracker.nonce = actualNonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);
        }
      });

      let replacementFailed = false;
      const receipt = await mainnetPublicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        onReplaced: (replacement) => {
          tracker.replacedByHash = replacement.transaction.hash;
          tracker.nonce = replacement.transaction.nonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);

          const match = validateReplacementTx(replacement.transaction, {
            sender: address,
            target,
            calldata,
            value: 0n,
            nonce: tracker.nonce,
            chainId: 196,
          });
          if (!match.valid) {
            replacementFailed = true;
            setIsRecoveryPaused(true);
            setRecoveryReason(`REPLACEMENT_MISMATCH: ${match.reason}`);
          }
        },
      });

      if (replacementFailed) {
        clearPersistedTxTracker();
        setActiveTracker(null);
        return;
      }

      if (receipt.status !== "success") {
        throw new Error("Operator authorization transaction reverted on-chain");
      }

      tracker.status = "reconciling";
      setActiveTracker({ ...tracker });

      const updatedState = await refreshLiveState();
      if (!updatedState) {
        throw new Error("STATE_REFRESH_FAILED: Operator authorization confirmed but live state refresh failed. Click Re-Scan to reconcile.");
      }

      if (updatedState.operator) {
        clearPersistedTxTracker();
        setActiveTracker(null);
        setStep(PublishStep.PublishCircuit);
      } else {
        setIsRecoveryPaused(true);
        setRecoveryReason("Operator approval check returned false after mining. Reconciliation required.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to authorize operator";
      setActionError(msg);
      if (activeTrackerRef.current) {
        const recon = await reconcileTransactionOnChain(mainnetPublicClient, activeTrackerRef.current);
        if (recon.status === "reverted") {
          clearPersistedTxTracker();
          setActiveTracker(null);
        } else if (recon.status === "recovery_paused") {
          setIsRecoveryPaused(true);
          setRecoveryReason(recon.error ?? "Operator authorization outcome ambiguous.");
        }
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

  /**
   * Transaction 4: Publish SIGNATURE Contingency Circuit.
   */
  const handlePublishCircuit = async () => {
    if (!address || !isMainnet || isSubmittingRef.current) return;
    if (activeTracker && activeTracker.status !== "idle") return;

    if (!preflight4 || !preflight4.allowed || !preflight4.gas) {
      setActionError("Preflight safety gates not met. Publication blocked.");
      return;
    }

    isSubmittingRef.current = true;
    setActionError(null);
    setReconciliationNotice(null);

    const preBalance = nandBalance;
    const { bufferedGasLimit, protocolFeeOkb } = preflight4.gas;

    const netlist = buildStatusNetlist();
    const netlistHex = `0x${Buffer.from(netlist.bytes).toString("hex")}` as `0x${string}`;
    const target = MAINNET_CONTRACTS.LINGXI_PROCESSOR;
    const calldata = encodeFunctionData({
      abi: processorAbi,
      functionName: "tapeout",
      args: [netlistHex, 128, 2],
    });

    try {
      const hash = await writeContractAsync({
        address: target,
        abi: processorAbi,
        functionName: "tapeout",
        args: [netlistHex, 128, 2],
        value: protocolFeeOkb,
        gas: bufferedGasLimit,
        chainId: 196,
      });

      const tracker: ActiveTxTracker = {
        chainId: 196,
        sender: address,
        hash,
        step: PublishStep.PublishCircuit,
        submittedAt: Date.now(),
        status: "mining",
        expectedTarget: target,
        expectedCalldata: calldata,
        expectedValue: protocolFeeOkb,
      };
      setActiveTracker(tracker);
      persistTxTracker(tracker);

      fetchActualNonce(mainnetPublicClient, hash, 3, 500).then((actualNonce) => {
        if (actualNonce !== null) {
          tracker.nonce = actualNonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);
        }
      });

      let replacementFailed = false;
      const receipt = await mainnetPublicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
        onReplaced: (replacement) => {
          tracker.replacedByHash = replacement.transaction.hash;
          tracker.nonce = replacement.transaction.nonce;
          setActiveTracker({ ...tracker });
          persistTxTracker(tracker);

          const match = validateReplacementTx(replacement.transaction, {
            sender: address,
            target,
            calldata,
            value: protocolFeeOkb,
            nonce: tracker.nonce,
            chainId: 196,
          });
          if (!match.valid) {
            replacementFailed = true;
            setIsRecoveryPaused(true);
            setRecoveryReason(`REPLACEMENT_MISMATCH: ${match.reason}`);
          }
        },
      });

      if (replacementFailed) {
        clearPersistedTxTracker();
        setActiveTracker(null);
        return;
      }

      if (receipt.status !== "success") {
        throw new Error("Circuit publication transaction reverted on-chain");
      }

      // C4 Event Validation 1: ERC-721 Transfer (mint) on Lingxi Processor
      const mintLogs = parseEventLogs({
        abi: processorAbi,
        logs: receipt.logs,
        eventName: "Transfer",
      });

      let extractedCircuitId: bigint | null = null;
      for (const log of mintLogs) {
        const val = validateCircuitMintLog(log, address);
        if (val.valid && val.circuitId !== undefined) {
          extractedCircuitId = val.circuitId;
          break;
        }
      }

      if (extractedCircuitId === null) {
        throw new Error(
          "EVENT_EVIDENCE_FAILED: Transaction receipt did not contain authentic ERC-721 Transfer mint event from Lingxi Processor."
        );
      }

      // C4 Event Validation 2: Transistor Burn on Transistor Proxy (HALT IF MALFORMED OR MISSING)
      const burnLogs = parseEventLogs({
        abi: transistorsAbi,
        logs: receipt.logs,
        eventName: "TransferSingle",
      });

      const validBurn = burnLogs.some((l) => validateBurnLog(l, address).valid);
      if (!validBurn) {
        setIsRecoveryPaused(true);
        setRecoveryReason(
          "BURN_EVENT_MISSING_OR_MALFORMED: Circuit NFT was minted, but the expected 2,257 NAND TransferSingle burn event by Lingxi Processor was not verified. Workflow halted into reconciliation state."
        );
        clearPersistedTxTracker();
        setActiveTracker(null);
        return;
      }

      tracker.status = "reconciling";
      setActiveTracker({ ...tracker });

      const updatedState = await refreshLiveState();
      if (!updatedState) {
        throw new Error("STATE_REFRESH_FAILED: Publication confirmed but balance refresh failed. Click Re-Scan to reconcile.");
      }

      if (updatedState.nand !== preBalance - PUBLICATION_CONSTANTS.NAND_GATE_COUNT) {
        setReconciliationNotice(
          `Publication verified. Note: Secondary NAND balance delta discrepancy detected due to external activity. Current: ${updatedState.nand.toString()}`
        );
      }

      setIsRecoveryPaused(false);
      setRecoveryReason(null);
      clearPersistedTxTracker();
      setActiveTracker(null);
      setConfirmedCircuitId(extractedCircuitId);
      setStep(PublishStep.VerifiedComplete);

      await triggerPostPublicationVerification(extractedCircuitId, address);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to publish circuit";
      setActionError(msg);
      if (activeTrackerRef.current) {
        const recon = await reconcileTransactionOnChain(mainnetPublicClient, activeTrackerRef.current);
        if (recon.status === "reverted") {
          clearPersistedTxTracker();
          setActiveTracker(null);
        } else if (recon.status === "recovery_paused") {
          setIsRecoveryPaused(true);
          setRecoveryReason(recon.error ?? "Publication outcome ambiguous.");
        }
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

  /**
   * Optional User-Initiated Revocation Action.
   */
  const handleRevokeOperator = async () => {
    if (!address || !isMainnet || isSubmittingRef.current) return;
    if (activeTracker && activeTracker.status !== "idle") return;

    setIsRevoking(true);
    isSubmittingRef.current = true;
    setActionError(null);

    try {
      const hash = await writeContractAsync({
        address: MAINNET_CONTRACTS.TRANSISTOR_PROXY,
        abi: transistorsAbi,
        functionName: "setApprovalForAll",
        args: [MAINNET_CONTRACTS.LINGXI_PROCESSOR, false],
        chainId: 196,
      });

      const receipt = await mainnetPublicClient.waitForTransactionReceipt({
        hash,
        confirmations: 1,
      });

      if (receipt.status === "success") {
        setRevocationSuccess(true);
        setIsOperatorApproved(false);
        await refreshLiveState();
      }
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke operator approval");
    } finally {
      setIsRevoking(false);
      isSubmittingRef.current = false;
    }
  };

  // SSR hydration safety
  if (!mounted) {
    return (
      <main className="sig-page-container" style={{ minHeight: "80vh", padding: "2rem" }}>
        <div style={{ maxWidth: 900, margin: "0 auto" }}>
          <div className="sig-card" style={{ padding: "2rem", textAlign: "center" }}>
            <span className="sig-mono" style={{ color: "var(--sig-text-muted)" }}>
              Initializing Publication Environment...
            </span>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="sig-page-container" style={{ minHeight: "80vh", padding: "2rem 1rem" }}>
      <div style={{ maxWidth: 900, margin: "0 auto" }}>

        {/* Navigation Breadcrumb */}
        <div style={{ marginBottom: "1.5rem" }}>
          <Link
            href="/"
            style={{
              fontSize: "0.85rem",
              color: "var(--sig-text-slate)",
              textDecoration: "none",
              display: "inline-flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            ← Return to SIGNATURE Dashboard
          </Link>
        </div>

        {/* Route Header */}
        <div style={{ marginBottom: "2rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.5rem" }}>
            <span className="sig-badge sig-badge-mint">Milestone 6.4 — TapeOut Production</span>
            <span className={`sig-badge ${isMainnet ? "sig-badge-mint" : "sig-badge-caution"}`}>
              {isMainnet ? "X Layer Mainnet (196)" : `Unsupported Network (${chainId ?? "None"})`}
            </span>
          </div>
          <h1 style={{ fontSize: "1.85rem", fontWeight: 700, margin: "0 0 0.5rem 0", letterSpacing: "-0.02em" }}>
            SIGNATURE Contingency Vault Publication
          </h1>
          <p style={{ color: "var(--sig-text-muted)", fontSize: "0.95rem", margin: 0, maxWidth: 720 }}>
            Four-transaction sequential deployment of the verified 2,257 NAND hardware contingency circuit
            to the Lingxi Processor on X Layer Mainnet.
          </p>
        </div>

        {/* Network Enforcement Banner */}
        {!isMainnet && isConnected && (
          <div
            className="sig-card"
            style={{
              padding: "1.25rem",
              marginBottom: "1.5rem",
              background: "rgba(239, 68, 68, 0.08)",
              border: "1px solid rgba(239, 68, 68, 0.3)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "1rem" }}>
              <div>
                <div style={{ fontWeight: 700, color: "var(--sig-danger)", marginBottom: "0.25rem" }}>
                  Network Mismatch: X Layer Mainnet Required
                </div>
                <div style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)" }}>
                  You are currently connected to Chain ID {chainId}. TapeOut publication strictly targets X Layer Mainnet (Chain ID 196).
                </div>
              </div>
              <button
                type="button"
                className="sig-btn sig-btn-primary sig-btn-sm"
                onClick={() => switchChain({ chainId: 196 })}
              >
                Switch to X Layer Mainnet
              </button>
            </div>
          </div>
        )}

        {/* C1: Account Change Observer Notice */}
        {accountChangeNotice && (
          <div
            className="sig-card"
            style={{
              padding: "1rem 1.25rem",
              marginBottom: "1.5rem",
              background: "rgba(245, 158, 11, 0.08)",
              border: "1px solid rgba(245, 158, 11, 0.3)",
              color: "var(--sig-caution)",
              fontSize: "0.85rem",
            }}
          >
            {accountChangeNotice}
          </div>
        )}

        {/* Error / Reconciliation Notice */}
        {actionError && (
          <div
            className="sig-card"
            style={{
              padding: "1rem 1.25rem",
              marginBottom: "1.5rem",
              background: "rgba(239, 68, 68, 0.08)",
              border: "1px solid rgba(239, 68, 68, 0.3)",
              color: "var(--sig-danger)",
              fontSize: "0.85rem",
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: "0.25rem" }}>Transaction Notice</div>
            <div>{actionError}</div>
          </div>
        )}

        {reconciliationNotice && (
          <div
            className="sig-card"
            style={{
              padding: "1rem 1.25rem",
              marginBottom: "1.5rem",
              background: "rgba(59, 130, 246, 0.08)",
              border: "1px solid rgba(59, 130, 246, 0.3)",
              color: "var(--sig-info)",
              fontSize: "0.85rem",
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: "0.25rem" }}>Reconciliation Notice</div>
            <div>{reconciliationNotice}</div>
          </div>
        )}

        {/* C2 / H2 Recovery Paused Guard */}
        {isRecoveryPaused && (
          <div
            className="sig-card"
            style={{
              padding: "1.25rem",
              marginBottom: "1.5rem",
              background: "rgba(245, 158, 11, 0.08)",
              border: "1px solid rgba(245, 158, 11, 0.3)",
            }}
          >
            <div style={{ fontWeight: 700, color: "var(--sig-caution)", marginBottom: "0.5rem" }}>
              Publication Paused for Safety Reconciliation
            </div>
            <p style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)", margin: "0 0 1rem 0" }}>
              {recoveryReason}
            </p>
            <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
              <button
                type="button"
                className="sig-btn sig-btn-secondary sig-btn-sm"
                onClick={executeRecovery}
              >
                Re-Scan On-Chain State
              </button>
            </div>
          </div>
        )}

        {/* Live Balances & State Strip */}
        <div
          className="sig-card"
          style={{
            padding: "1rem 1.25rem",
            marginBottom: "1.75rem",
            background: "var(--sig-surface-raised)",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
            gap: "1rem",
          }}
        >
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>OKB Balance</div>
            <div className="sig-mono" style={{ fontSize: "0.95rem", fontWeight: 700 }}>
              {formatEther(okbBalance).slice(0, 8)} OKB
            </div>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>BEM Balance</div>
            <div className="sig-mono" style={{ fontSize: "0.95rem", fontWeight: 700 }}>
              {formatUnits(bemBalance, 8)} BEM
            </div>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>BEM Allowance</div>
            <div className="sig-mono" style={{ fontSize: "0.95rem", fontWeight: 700 }}>
              {formatUnits(bemAllowance, 8)} BEM
            </div>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>NAND Balance</div>
            <div className="sig-mono" style={{ fontSize: "0.95rem", fontWeight: 700 }}>
              {nandBalance.toString()} / 2,257
            </div>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>Operator Approval</div>
            <div className="sig-mono" style={{ fontSize: "0.95rem", fontWeight: 700, color: isOperatorApproved ? "var(--sig-mint)" : "var(--sig-text-muted)" }}>
              {isOperatorApproved ? "Approved" : "Not Approved"}
            </div>
          </div>
          <div>
            <div style={{ fontSize: "0.75rem", color: "var(--sig-text-slate)" }}>Circuits Owned</div>
            <div className="sig-mono" style={{ fontSize: "0.95rem", fontWeight: 700 }}>
              {processorBalance.toString()}
            </div>
          </div>
        </div>

        {/* M3: Authoritative Recovery Initializing State */}
        {isInitializing && (
          <div className="sig-card" style={{ padding: "2.5rem", textAlign: "center", marginBottom: "2rem" }}>
            <span className="dot dot-active" style={{ display: "inline-block", width: 12, height: 12, marginBottom: "1rem" }} />
            <h3 style={{ fontSize: "1.15rem", margin: "0 0 0.5rem 0" }}>Authoritatively Reconciling On-Chain State...</h3>
            <p style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)", margin: 0 }}>
              Querying X Layer Mainnet RPC for verified circuit ownership, BEM allowance, NAND token inventory, and operator approval.
            </p>
          </div>
        )}

        {/* Step Progression Bar (only rendered once initialized) */}
        {!isInitializing && (
          <div style={{ display: "flex", gap: "0.5rem", marginBottom: "2rem" }}>
            {[
              { num: 1, label: "1. Approve BEM" },
              { num: 2, label: "2. Mint NAND" },
              { num: 3, label: "3. Authorize Operator" },
              { num: 4, label: "4. Publish Circuit" },
              { num: 5, label: "5. Verified" },
            ].map((s) => (
              <div
                key={s.num}
                style={{
                  flex: 1,
                  padding: "0.6rem 0.5rem",
                  borderRadius: "var(--sig-radius-sm)",
                  textAlign: "center",
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  background:
                    step === s.num
                      ? "var(--sig-surface-raised)"
                      : step > s.num
                      ? "rgba(52, 211, 153, 0.1)"
                      : "rgba(255, 255, 255, 0.03)",
                  border:
                    step === s.num
                      ? "1px solid var(--sig-mint)"
                      : step > s.num
                      ? "1px solid rgba(52, 211, 153, 0.3)"
                      : "1px solid var(--sig-border-subtle)",
                  color:
                    step === s.num
                      ? "var(--sig-mint)"
                      : step > s.num
                      ? "var(--sig-active)"
                      : "var(--sig-text-slate)",
                }}
              >
                {step > s.num ? `✓ ${s.label.split(". ")[1]}` : s.label}
              </div>
            ))}
          </div>
        )}

        {/* Active Transaction Monitor Bar */}
        {activeTracker && activeTracker.status !== "idle" && (
          <div
            className="sig-card"
            style={{
              padding: "1rem 1.25rem",
              marginBottom: "1.5rem",
              background: "rgba(59, 130, 246, 0.08)",
              border: "1px solid rgba(59, 130, 246, 0.3)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "1rem",
            }}
          >
            <div>
              <div style={{ fontWeight: 700, fontSize: "0.85rem", color: "var(--sig-info)", marginBottom: "0.25rem" }}>
                Active Transaction in Progress (Lock Active)
              </div>
              <div className="sig-mono" style={{ fontSize: "0.8rem", color: "var(--sig-text-muted)" }}>
                Hash: {activeTracker.hash} | Nonce: {activeTracker.nonce} | Status: {activeTracker.status.toUpperCase()}
              </div>
            </div>
            <a
              href={`https://www.okx.com/web3/explorer/xlayer/tx/${activeTracker.hash}`}
              target="_blank"
              rel="noreferrer"
              className="sig-btn sig-btn-secondary sig-btn-sm"
            >
              View on OKX Explorer ↗
            </a>
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 1: APPROVE BEM                                                       */}
        {/* ========================================================================= */}
        {!isInitializing && step === PublishStep.ApproveBem && (
          <div className="sig-card" style={{ padding: "1.75rem" }}>
            <h2 style={{ fontSize: "1.35rem", margin: "0 0 0.5rem 0" }}>
              Step 1: Approve Protocol Fee (0.01 BEM)
            </h2>
            <p style={{ color: "var(--sig-text-muted)", fontSize: "0.9rem", margin: "0 0 1.5rem 0" }}>
              Approve the Transistor proxy to pull exactly 0.01 BEM. This is strictly non-max,
              enforcing the principle of least privilege.
            </p>

            <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
              <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: "0.5rem", fontSize: "0.85rem" }}>
                <span style={{ color: "var(--sig-text-slate)" }}>Target Contract:</span>
                <span className="sig-mono">{MAINNET_CONTRACTS.BEM_TOKEN} (BEM Token)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Spender:</span>
                <span className="sig-mono">{MAINNET_CONTRACTS.TRANSISTOR_PROXY} (Transistor Proxy)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Method:</span>
                <span className="sig-mono">approve(spender, 1000000)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Allowance Amount:</span>
                <span className="sig-mono">0.01 BEM (1,000,000 units @ 8 decimals)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Preflight Status:</span>
                <span className="sig-mono" style={{ color: preflight1?.allowed ? "var(--sig-mint)" : "var(--sig-caution)" }}>
                  {preflight1?.allowed
                    ? `Ready — Est Gas: ${preflight1.gas?.estimatedGas.toString()} (${preflight1.gas?.isEip1559 ? "EIP-1559" : "Legacy"})`
                    : preflight1?.haltReason ?? "Evaluating..."}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="sig-btn sig-btn-primary"
              disabled={
                !isMainnet ||
                (activeTracker !== null && activeTracker.status !== "idle") ||
                !preflight1?.allowed ||
                bemBalance < PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE
              }
              onClick={handleApproveBem}
            >
              {activeTracker?.status === "awaiting_wallet"
                ? "Confirming in OKX Wallet..."
                : activeTracker?.status === "mining"
                ? "Mining BEM Approval..."
                : "Approve 0.01 BEM"}
            </button>
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 2: MINT NAND TRANSISTORS                                             */}
        {/* ========================================================================= */}
        {!isInitializing && step === PublishStep.MintNand && (
          <div className="sig-card" style={{ padding: "1.75rem" }}>
            <h2 style={{ fontSize: "1.35rem", margin: "0 0 0.5rem 0" }}>
              Step 2: Mint 2,257 NAND Transistors
            </h2>
            <p style={{ color: "var(--sig-text-muted)", fontSize: "0.9rem", margin: "0 0 1.5rem 0" }}>
              Mints the 2,257 NAND transistor primitives (ERC-1155 Token ID 0) required by the Lingxi Processor
              to fabricate the SIGNATURE hardware contingency circuit.
            </p>

            <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
              <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: "0.5rem", fontSize: "0.85rem" }}>
                <span style={{ color: "var(--sig-text-slate)" }}>Target Contract:</span>
                <span className="sig-mono">{MAINNET_CONTRACTS.TRANSISTOR_PROXY} (Transistor Proxy)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Method:</span>
                <span className="sig-mono">mint(id: 0, amount: 2257)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Token ID / Quantity:</span>
                <span className="sig-mono">ID 0 (NAND) / 2,257 units</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Protocol Fee:</span>
                <span className="sig-mono">0.01 BEM (settled via Step 1 allowance)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Preflight Status:</span>
                <span className="sig-mono" style={{ color: preflight2?.allowed ? "var(--sig-mint)" : "var(--sig-caution)" }}>
                  {preflight2?.allowed
                    ? `Ready — Est Gas: ${preflight2.gas?.estimatedGas.toString()} (${preflight2.gas?.isEip1559 ? "EIP-1559" : "Legacy"})`
                    : preflight2?.haltReason ?? "Evaluating..."}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="sig-btn sig-btn-primary"
              disabled={
                !isMainnet ||
                (activeTracker !== null && activeTracker.status !== "idle") ||
                !preflight2?.allowed ||
                bemAllowance < PUBLICATION_CONSTANTS.BEM_PROTOCOL_FEE
              }
              onClick={handleMintNand}
            >
              {activeTracker?.status === "awaiting_wallet"
                ? "Confirming in OKX Wallet..."
                : activeTracker?.status === "mining"
                ? "Mining 2,257 NAND Primitives..."
                : "Mint 2,257 NAND Transistors"}
            </button>
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 3: AUTHORIZE OPERATOR (ERC-1155)                                     */}
        {/* ========================================================================= */}
        {!isInitializing && step === PublishStep.AuthorizeOperator && (
          <div className="sig-card" style={{ padding: "1.75rem" }}>
            <h2 style={{ fontSize: "1.35rem", margin: "0 0 0.5rem 0" }}>
              Step 3: Authorize Processor Operator
            </h2>
            <p style={{ color: "var(--sig-text-muted)", fontSize: "0.9rem", margin: "0 0 1.5rem 0" }}>
              Grants the Lingxi Processor contract operator permission to transfer and burn your 2,257 NAND transistors
              during the upcoming circuit publication.
            </p>

            <div className="sig-card" style={{ background: "rgba(245, 158, 11, 0.05)", border: "1px solid rgba(245, 158, 11, 0.2)", marginBottom: "1.5rem", padding: "1.25rem" }}>
              <div style={{ fontWeight: 700, fontSize: "0.85rem", color: "var(--sig-caution)", marginBottom: "0.25rem" }}>
                SECURITY & SCOPE DISCLOSURE
              </div>
              <div style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)" }}>
                This approval gives the Lingxi Processor contract operator rights solely over your ERC-1155 transistors
                so it can burn them during publication. It does NOT grant access to your wallet, native OKB, or BEM tokens.
                You can revoke this approval at Step 5.
              </div>
            </div>

            <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
              <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: "0.5rem", fontSize: "0.85rem" }}>
                <span style={{ color: "var(--sig-text-slate)" }}>Target Contract:</span>
                <span className="sig-mono">{MAINNET_CONTRACTS.TRANSISTOR_PROXY} (Transistor Proxy)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Operator:</span>
                <span className="sig-mono">{MAINNET_CONTRACTS.LINGXI_PROCESSOR} (Lingxi Processor)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Method:</span>
                <span className="sig-mono">setApprovalForAll(operator, true)</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Preflight Status:</span>
                <span className="sig-mono" style={{ color: preflight3?.allowed ? "var(--sig-mint)" : "var(--sig-caution)" }}>
                  {preflight3?.allowed
                    ? `Ready — Est Gas: ${preflight3.gas?.estimatedGas.toString()} (${preflight3.gas?.isEip1559 ? "EIP-1559" : "Legacy"})`
                    : preflight3?.haltReason ?? "Evaluating..."}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="sig-btn sig-btn-primary"
              disabled={
                !isMainnet ||
                (activeTracker !== null && activeTracker.status !== "idle") ||
                !preflight3?.allowed ||
                nandBalance < PUBLICATION_CONSTANTS.NAND_GATE_COUNT
              }
              onClick={handleAuthorizeOperator}
            >
              {activeTracker?.status === "awaiting_wallet"
                ? "Confirming in OKX Wallet..."
                : activeTracker?.status === "mining"
                ? "Authorizing Operator..."
                : "Authorize Operator Approval"}
            </button>
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 4: PUBLISH CONTINGENCY CIRCUIT (TAPE-OUT)                            */}
        {/* ========================================================================= */}
        {!isInitializing && step === PublishStep.PublishCircuit && (
          <div className="sig-card" style={{ padding: "1.75rem" }}>
            <h2 style={{ fontSize: "1.35rem", margin: "0 0 0.5rem 0" }}>
              Step 4: Publish Contingency Circuit (0.0013 OKB)
            </h2>
            <p style={{ color: "var(--sig-text-muted)", fontSize: "0.9rem", margin: "0 0 1.5rem 0" }}>
              Submits the canonical 2,257 NAND circuit bytecode to Lingxi Processor #419.
              The processor deploys the bytecode via SSTORE2 and mints the circuit NFT.
            </p>

            {/* Cryptographic & Architectural Preflight Card */}
            {preflight4?.netlistDetails && (
              <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
                <div style={{ fontSize: "0.85rem", fontWeight: 700, color: "var(--sig-mint)", marginBottom: "0.75rem" }}>
                  CANONICAL ARCHITECTURAL INTEGRITY (IN-MEMORY SYNTHESIS)
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: "0.4rem", fontSize: "0.85rem" }}>
                  <span style={{ color: "var(--sig-text-slate)" }}>Circuit Dimensions:</span>
                  <span className="sig-mono">128 Inputs, 2 Outputs, 0 State, 2,257 Gates</span>

                  <span style={{ color: "var(--sig-text-slate)" }}>Netlist Bytecode:</span>
                  <span className="sig-mono">{preflight4.netlistDetails.byteLength} bytes</span>

                  <span style={{ color: "var(--sig-text-slate)" }}>Calldata Size:</span>
                  <span className="sig-mono">{preflight4.netlistDetails.calldataBytes} bytes (exact 15,940 bytes)</span>

                  <span style={{ color: "var(--sig-text-slate)" }}>Keccak-256 Digest:</span>
                  <span className="sig-mono">{preflight4.netlistDetails.keccak}</span>

                  <span style={{ color: "var(--sig-text-slate)" }}>SHA-256 Digest:</span>
                  <span className="sig-mono">{preflight4.netlistDetails.sha}</span>
                </div>
              </div>
            )}

            {/* Unified Gas Policy Preflight Card */}
            <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
              <div style={{ fontSize: "0.85rem", fontWeight: 700, color: "var(--sig-active)", marginBottom: "0.75rem" }}>
                UNIFIED GAS POLICY &amp; AFFORDABILITY PREFLIGHT
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: "0.4rem", fontSize: "0.85rem" }}>
                <span style={{ color: "var(--sig-text-slate)" }}>Protocol Fee:</span>
                <span className="sig-mono">0.0013 OKB (verified on-chain via TAPEOUT_FEE())</span>

                <span style={{ color: "var(--sig-text-slate)" }}>Live Gas Estimate:</span>
                <span className="sig-mono">
                  {preflight4?.gas ? `${preflight4.gas.estimatedGas.toString()} gas` : "Evaluating..."}
                </span>

                <span style={{ color: "var(--sig-text-slate)" }}>Buffered Gas Limit (+15%):</span>
                <span className="sig-mono">
                  {preflight4?.gas ? `${preflight4.gas.bufferedGasLimit.toString()} gas` : "Evaluating..."}
                </span>

                <span style={{ color: "var(--sig-text-slate)" }}>Plausibility &amp; Ceiling:</span>
                <span className="sig-mono">
                  {preflight4?.allowed ? "✓ Satisfies 3.10M floor &amp; 8.50M ceiling" : preflight4?.haltReason ?? "Checking..."}
                </span>

                <span style={{ color: "var(--sig-text-slate)" }}>Max Exposure (Fee + Gas):</span>
                <span className="sig-mono">
                  {preflight4?.gas ? `${formatEther(preflight4.gas.totalRequiredOkb)} OKB` : "Calculating..."}
                </span>
              </div>
            </div>

            <button
              type="button"
              className="sig-btn sig-btn-primary"
              disabled={
                !isMainnet ||
                (activeTracker !== null && activeTracker.status !== "idle") ||
                !preflight4?.allowed ||
                !preflight4?.gas ||
                nandBalance < PUBLICATION_CONSTANTS.NAND_GATE_COUNT ||
                !isOperatorApproved
              }
              onClick={handlePublishCircuit}
            >
              {activeTracker?.status === "awaiting_wallet"
                ? "Confirming in OKX Wallet..."
                : activeTracker?.status === "mining"
                ? "Publishing & Deploying SSTORE2 Bytecode..."
                : "Publish Circuit (0.0013 OKB)"}
            </button>
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 5: POST-PUBLICATION AUTHORITATIVE VERIFICATION (C3)                  */}
        {/* ========================================================================= */}
        {!isInitializing && step === PublishStep.VerifiedComplete && (
          <div className="sig-card" style={{ padding: "1.75rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "1rem" }}>
              <span
                className={`dot ${verificationState === "VERIFIED" ? "dot-active" : "dot-caution"}`}
                style={{ width: 12, height: 12 }}
              />
              <h2 style={{ fontSize: "1.35rem", margin: 0, color: verificationState === "VERIFIED" ? "var(--sig-active)" : "var(--sig-caution)" }}>
                {verificationState === "VERIFIED"
                  ? "Circuit Published & Verified on X Layer Mainnet"
                  : verificationState === "VERIFICATION_RUNNING"
                  ? "Authoritative Verification in Progress..."
                  : "Publication Confirmed — Verification Incomplete"}
              </h2>
            </div>

            <p style={{ color: "var(--sig-text-muted)", fontSize: "0.9rem", margin: "0 0 1.5rem 0" }}>
              {verificationState === "VERIFIED"
                ? "The SIGNATURE contingency vault circuit is deployed to SSTORE2 and registered on the Lingxi Processor. Live on-chain evaluation confirms 100% parity with local TAP-02 logic across all interior and boundary vectors."
                : "Publication transaction succeeded on-chain. Verification of metadata, cryptographic hash, and live TAP-02 execution is pending or encountered an issue."}
            </p>

            {/* Confirmed Circuit ID Banner (NO hardcoded fallback) */}
            <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                <span style={{ fontSize: "0.85rem", color: "var(--sig-text-slate)" }}>Confirmed Circuit ID</span>
                <span className="sig-badge sig-badge-mint" style={{ fontSize: "0.95rem" }}>
                  {confirmedCircuitId !== null ? `Circuit #${confirmedCircuitId.toString()}` : "(Unconfirmed)"}
                </span>
              </div>
              <div className="sig-mono" style={{ fontSize: "0.8rem", color: "var(--sig-text-muted)", marginBottom: "0.5rem" }}>
                Processor Contract: {MAINNET_CONTRACTS.LINGXI_PROCESSOR}
              </div>
              {confirmedCircuitId !== null && (
                <a
                  href={`https://www.okx.com/web3/explorer/xlayer/token/${MAINNET_CONTRACTS.LINGXI_PROCESSOR}?id=${confirmedCircuitId.toString()}`}
                  target="_blank"
                  rel="noreferrer"
                  className="sig-btn sig-btn-secondary sig-btn-sm"
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem", marginTop: "0.5rem" }}
                >
                  View Circuit NFT on OKX Explorer ↗
                </a>
              )}
            </div>

            {/* Verification Failure Notice & Retry */}
            {verificationError && (
              <div className="sig-card" style={{ padding: "1.25rem", marginBottom: "1.5rem", background: "rgba(239, 68, 68, 0.08)", border: "1px solid rgba(239, 68, 68, 0.3)" }}>
                <div style={{ fontWeight: 700, color: "var(--sig-danger)", marginBottom: "0.25rem" }}>
                  Verification Error
                </div>
                <div style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)", marginBottom: "1rem" }}>
                  {verificationError}
                </div>
                {confirmedCircuitId !== null && address && (
                  <button
                    type="button"
                    className="sig-btn sig-btn-secondary sig-btn-sm"
                    onClick={() => triggerPostPublicationVerification(confirmedCircuitId, address)}
                  >
                    Retry Read-Only Verification
                  </button>
                )}
              </div>
            )}

            {/* Strict Parity Results Table */}
            {parityResults && (
              <div className="sig-card" style={{ background: "var(--sig-surface-raised)", marginBottom: "1.5rem", padding: "1.25rem" }}>
                <div style={{ fontSize: "0.85rem", color: "var(--sig-mint)", fontWeight: 700, marginBottom: "0.75rem" }}>
                  LIVE ON-CHAIN EVAL() PARITY RESULTS (STRICT 7-RULE ABI DECODER)
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                  {parityResults.map((p, idx) => (
                    <div key={idx} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0.5rem 0", borderBottom: "1px solid var(--sig-border-subtle)" }}>
                      <span className="sig-mono" style={{ fontSize: "0.85rem" }}>{p.name}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                        <span className="sig-mono" style={{ fontSize: "0.8rem", color: "var(--sig-text-muted)" }}>
                          Returned: {p.actualLabel}
                        </span>
                        <span className={`sig-badge ${p.passed ? "sig-badge-mint" : "sig-badge-caution"}`}>
                          {p.passed ? "✓ MATCH" : "✗ MISMATCH"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Optional Operator Revocation Card */}
            <div className="sig-card" style={{ padding: "1.25rem", border: "1px solid var(--sig-border-subtle)", background: "rgba(255,255,255,0.02)" }}>
              <div style={{ fontSize: "0.95rem", fontWeight: 700, marginBottom: "0.5rem" }}>
                Optional Security Action: Revoke Operator Approval
              </div>
              <p style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)", margin: "0 0 1rem 0" }}>
                Your circuit has been published. The processor no longer needs operator permission over your transistors.
                Revoking enforces the principle of least privilege. Any future publication will require re-authorizing.
              </p>
              {revocationSuccess || !isOperatorApproved ? (
                <div className="sig-badge sig-badge-mint" style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                  ✓ Operator Permission Revoked (Least Privilege Active)
                </div>
              ) : (
                <button
                  type="button"
                  className="sig-btn sig-btn-secondary sig-btn-sm"
                  disabled={!isMainnet || isRevoking || (activeTracker !== null && activeTracker.status !== "idle")}
                  onClick={handleRevokeOperator}
                >
                  {isRevoking ? "Revoking..." : "Revoke Transistor Operator Approval"}
                </button>
              )}
            </div>

            {/* Environment Variable Update Instruction */}
            {confirmedCircuitId !== null && (
              <div style={{ marginTop: "1.5rem", padding: "1rem", background: "rgba(52,211,153,0.05)", borderRadius: "var(--sig-radius-sm)", border: "1px solid rgba(52,211,153,0.2)" }}>
                <div style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--sig-active)", marginBottom: "0.25rem" }}>
                  CONFIGURATION UPDATE FOR VAULT VERIFIER
                </div>
                <div style={{ fontSize: "0.85rem", color: "var(--sig-text-muted)", marginBottom: "0.5rem" }}>
                  Add the confirmed circuit ID to your environment configuration to enable live Mainnet verification in the vault card:
                </div>
                <div className="sig-mono" style={{ background: "var(--sig-bg)", padding: "0.5rem 0.75rem", borderRadius: "4px", fontSize: "0.85rem", color: "var(--sig-mint)" }}>
                  NEXT_PUBLIC_TAPEOUT_CIRCUIT_ID={confirmedCircuitId.toString()}
                </div>
              </div>
            )}

          </div>
        )}

      </div>
    </main>
  );
}
