using namespace QPI;

// Protocol capacity and deposit bounds
constexpr uint64 QKEEP_MAX_VAULTS               = 16384ULL;
constexpr sint64 MIN_VAULT_DEPOSIT_QU           = 100000000LL;
constexpr sint64 CAP_PHASE1_QU                  = 10000000000LL;
constexpr sint64 CAP_PHASE2_QU                  = 100000000000LL;
constexpr sint64 CAP_UNCAPPED_QU                = 1000000000000000LL;
constexpr sint64 QK_CAP_EARLY                   = CAP_PHASE1_QU;
constexpr sint64 QK_CAP_GROWTH                  = CAP_PHASE2_QU;

// Epoch and tick timer bounds
constexpr uint16 QKEEP_MAX_EPOCH                = 9999;
constexpr uint16 MIN_GRACE_EPOCHS               = 2;
constexpr uint16 MAX_GRACE_EPOCHS               = 52;
constexpr uint16 MIN_NUDGE_EPOCHS               = 1;
constexpr uint16 MAX_NUDGE_EPOCHS               = 12;
constexpr uint16 MIN_CHALLENGE_EPOCHS           = 1;
constexpr uint16 MAX_CHALLENGE_EPOCHS           = 12;
constexpr uint16 MAX_VACATION_EPOCHS            = 26;
constexpr uint8  QKEEP_MAX_NUDGES               = 3;
constexpr uint32 NUDGE_MIN_TICK_SPACING         = 175000U;

// Encrypted contact and fee constants
constexpr uint16 MAX_CONTACT_CIPHERTEXT_BYTES   = 208;
constexpr sint64 CLAIM_FEE_BPS                  = 25LL;
constexpr sint64 QK_CLAIM_ONLY_FEE_BPS          = CLAIM_FEE_BPS;
constexpr sint64 QKEEP_BPS_DENOMINATOR          = 10000LL;

// Outsourced Computations notification constants
constexpr uint32 QKEEP_OC_MAGIC                 = 0x52504B51U;
constexpr uint16 QKEEP_OC_PROTOCOL_VERSION      = 1;
constexpr sint64 QKEEP_OC_INVOCATION_FEE_QU     = 10LL;

// Vault lifecycle states
constexpr uint8 STATE_EMPTY                     = 0;
constexpr uint8 STATE_ALIVE                     = 1;
constexpr uint8 STATE_NUDGING                   = 2;
constexpr uint8 STATE_CLAIMABLE                 = 3;
constexpr uint8 STATE_CLAIMED                   = 4;
constexpr uint8 STATE_VETOED_RESET              = 5;

// Outsourced Computation notification stage codes
constexpr uint8 OC_STAGE_NUDGE_1                = 1;
constexpr uint8 OC_STAGE_NUDGE_2                = 2;
constexpr uint8 OC_STAGE_NUDGE_3                = 3;
constexpr uint8 OC_STAGE_CLAIM_INITIATED        = 4;
constexpr uint8 OC_STAGE_CLAIM_VETOED           = 5;
constexpr uint8 OC_STAGE_CLAIM_FINALIZED        = 6;

// Procedure return status codes
constexpr uint8 QK_OK                           = 0;
constexpr uint8 QK_ERR_VAULT_EXISTS             = 1;
constexpr uint8 QK_ERR_VAULT_NOT_FOUND          = 2;
constexpr uint8 QK_ERR_NOT_PRINCIPAL            = 3;
constexpr uint8 QK_ERR_INVALID_STATE            = 4;
constexpr uint8 QK_ERR_INVALID_PARAMS           = 5;
constexpr uint8 QK_ERR_BELOW_MIN_DEPOSIT        = 6;
constexpr uint8 QK_ERR_EXCEEDS_DEPOSIT_CAP      = 7;
constexpr uint8 QK_ERR_TOO_EARLY                = 8;
constexpr uint8 QK_ERR_MAX_NUDGES_REACHED       = 9;
constexpr uint8 QK_ERR_COMMIT_MISMATCH          = 10;
constexpr uint8 QK_ERR_STORAGE_FULL             = 11;
constexpr uint8 QK_ERR_UNEXPECTED_REWARD        = 12;

struct QKEEP2
{
};

struct QKEEP : public ContractBase
{
    // Per-vault persistent record: 656 bytes exact, 8-byte aligned
    struct VaultRecord
    {
        id     principal;
        id     beneficiaryCommitHash;
        id     pendingBeneficiaryCommitHash;
        id     revealedBeneficiary;
        // Kit-recovery material: the commit salt lives ON-CHAIN so a lost heir kit
        // can be re-downloaded from chain state via getHeirCommitment (v0.2 UX).
        id     salt32;
        id     pendingSalt32;
        sint64 balanceQu;
        uint64 vaultNonce;
        uint32 lastNudgeTick;
        uint16 createdEpoch;
        uint16 lastHeartbeatEpoch;
        uint16 graceEpochs;
        uint16 extraGraceEpochs;
        uint16 nudgeEpochs;
        uint16 challengeEpochs;
        uint16 pendingBeneficiaryActivationEpoch;
        uint16 claimInitiatedEpoch;
        uint16 lastNudgeEpoch;
        uint16 relayerKeyEpoch;
        uint8  state;
        uint8  nudgeCount;
        uint8  notifyFlags;
        uint8  primaryCipherLen;
        uint8  backupCipherLen;
        SlowAnySizeArray<uint8, 3>   pad;
        SlowAnySizeArray<uint8, 208> primaryEncryptedContact;
        SlowAnySizeArray<uint8, 208> backupEncryptedContact;
    };

    STATIC_ASSERT(sizeof(VaultRecord) == 656ULL, VaultRecordSizeMustBe656Bytes);

    // 112-byte domain-separated K12 commit-reveal preimage:
    // tag16 (QKEEP-HEIR-V1-01) || principal32 || beneficiary32 || salt32
    struct HeirCommitPreimage
    {
        Array<uint8, 16> domainTag;
        id               principalId;
        id               beneficiaryId;
        Array<uint8, 32> salt;
    };

    STATIC_ASSERT(sizeof(HeirCommitPreimage) == 112ULL, HeirCommitPreimageSizeMustBe112Bytes);

    // OC payload (520 B) + interface live in src/oc_interfaces/QKeepNotify.h (namespace OCI):
    // the OCI registry is compiled BEFORE contract headers in contract_def.h, so the types
    // must exist in a standalone oc_interfaces header (Mock.h pattern). Layout is byte-identical
    // to spec §6; STATIC_ASSERT(520) is enforced there. QKEEP_OC_INVOCATION_FEE_QU below must
    // match the getInvocationFee value in QKeepNotify.h (custody check reserves exactly it).

    struct StateData
    {
        HashMap<id, VaultRecord, QKEEP_MAX_VAULTS> vaults;
        uint16 launchEpoch;
        uint64 activeVaultCount;
        sint64 totalLockedQu;
        sint64 totalClaimedQu;
        sint64 totalDividendsDistributedQu;
        sint64 accumulatedFeeRemainderQu;
    };

    static inline uint16 effectiveGraceDeadline(const VaultRecord& v)
    {
        return uint16(v.lastHeartbeatEpoch + v.graceEpochs + v.extraGraceEpochs);
    }

    static inline uint16 claimOpenEpoch(const VaultRecord& v)
    {
        return uint16(effectiveGraceDeadline(v) + v.nudgeEpochs);
    }

    static inline uint16 claimFinalizeEpoch(const VaultRecord& v)
    {
        return (v.state == STATE_CLAIMABLE) ? uint16(v.claimInitiatedEpoch + v.challengeEpochs) : uint16(0);
    }

    static inline sint64 currentPerVaultCap(uint16 launchEpoch, uint16 currentEpoch)
    {
        if (currentEpoch < uint16(launchEpoch + 3))
        {
            return CAP_PHASE1_QU;
        }
        if (currentEpoch < uint16(launchEpoch + 6))
        {
            return CAP_PHASE2_QU;
        }
        return CAP_UNCAPPED_QU;
    }

    // Lazy pending-beneficiary promotion: activates only if scheduled activation
    // matured on or before effectiveGraceDeadline while the vault remained ALIVE.
    static inline bit resolveActiveBeneficiary(VaultRecord& v, uint16 currentEpoch)
    {
        if (v.pendingBeneficiaryActivationEpoch != 0
            && v.state == STATE_ALIVE
            && currentEpoch >= v.pendingBeneficiaryActivationEpoch
            && v.pendingBeneficiaryActivationEpoch <= effectiveGraceDeadline(v))
        {
            v.beneficiaryCommitHash = v.pendingBeneficiaryCommitHash;
            v.pendingBeneficiaryCommitHash = NULL_ID;
            v.salt32 = v.pendingSalt32;
            v.pendingSalt32 = NULL_ID;
            v.pendingBeneficiaryActivationEpoch = 0;
            return true;
        }
        return false;
    }

    // Populate 112-byte preimage with 16-byte ASCII domain tag QKEEP-HEIR-V1-01
    static inline void populateHeirPreimage(
        HeirCommitPreimage& preimage,
        const id& principalId,
        const id& beneficiaryId,
        const Array<uint8, 32>& salt)
    {
        setMemory(preimage, 0);
        preimage.domainTag.set(0,  uint8(Ch::Q));
        preimage.domainTag.set(1,  uint8(Ch::K));
        preimage.domainTag.set(2,  uint8(Ch::E));
        preimage.domainTag.set(3,  uint8(Ch::E));
        preimage.domainTag.set(4,  uint8(Ch::P));
        preimage.domainTag.set(5,  uint8(Ch::minus));
        preimage.domainTag.set(6,  uint8(Ch::H));
        preimage.domainTag.set(7,  uint8(Ch::E));
        preimage.domainTag.set(8,  uint8(Ch::I));
        preimage.domainTag.set(9,  uint8(Ch::R));
        preimage.domainTag.set(10, uint8(Ch::minus));
        preimage.domainTag.set(11, uint8(Ch::V));
        preimage.domainTag.set(12, uint8(Ch::_1));
        preimage.domainTag.set(13, uint8(Ch::minus));
        preimage.domainTag.set(14, uint8(Ch::_0));
        preimage.domainTag.set(15, uint8(Ch::_1));
        preimage.principalId = principalId;
        preimage.beneficiaryId = beneficiaryId;
        preimage.salt = salt;
    }

    struct emitOcNotification_input
    {
        VaultRecord vault;
        uint8       stage;
        sint64      reportedBalanceQu;
        uint16      nextDeadlineEpoch;
    };
    struct emitOcNotification_output
    {
        sint64 invocationId;
    };
    struct emitOcNotification_locals
    {
        Entity               selfEntity;
        sint64               selfBalance;
        sint64               requiredCustody;
        OCI::QKeepOcNotifyRequest ocReq;
    };
    PRIVATE_PROCEDURE_WITH_LOCALS(emitOcNotification)
    {
        output.invocationId = -1;

        qpi.getEntity(SELF, locals.selfEntity);
        locals.selfBalance = locals.selfEntity.incomingAmount - locals.selfEntity.outgoingAmount;
        locals.requiredCustody = state.get().totalLockedQu + state.get().accumulatedFeeRemainderQu;

        // Protect principal vault custody: only invoke OC when free Spectrum surplus covers the OC burn fee
        if (locals.selfBalance < locals.requiredCustody + QKEEP_OC_INVOCATION_FEE_QU)
        {
            return;
        }

        setMemory(locals.ocReq, 0);
        locals.ocReq.magic = QKEEP_OC_MAGIC;
        locals.ocReq.protocolVersion = QKEEP_OC_PROTOCOL_VERSION;
        locals.ocReq.stage = input.stage;
        locals.ocReq.notifyFlags = input.vault.notifyFlags;
        locals.ocReq.vaultNonce = input.vault.vaultNonce;
        locals.ocReq.principalId = input.vault.principal;
        if (input.stage >= OC_STAGE_CLAIM_INITIATED)
        {
            locals.ocReq.revealedBeneficiaryId = input.vault.revealedBeneficiary;
        }
        else
        {
            locals.ocReq.revealedBeneficiaryId = NULL_ID;
        }
        locals.ocReq.balanceQu = input.reportedBalanceQu;
        locals.ocReq.currentEpoch = qpi.epoch();
        locals.ocReq.nextDeadlineEpoch = input.nextDeadlineEpoch;
        locals.ocReq.triggerTick = qpi.tick();
        locals.ocReq.relayerKeyEpoch = input.vault.relayerKeyEpoch;
        locals.ocReq.primaryCipherLen = input.vault.primaryCipherLen;
        locals.ocReq.backupCipherLen = input.vault.backupCipherLen;
        locals.ocReq.primaryEncryptedContact = input.vault.primaryEncryptedContact;
        locals.ocReq.backupEncryptedContact = input.vault.backupEncryptedContact;

        output.invocationId = INVOKE_OC(OCI::QKeepNotifyOcInterface, locals.ocReq);
    }

public:
    // -------------------------------------------------------------------------
    // 1. createVault (Procedure ID = 1)
    // -------------------------------------------------------------------------
    struct createVault_input
    {
        id     beneficiaryCommitHash;
        id     salt32;
        uint16 graceEpochs;
        uint16 nudgeEpochs;
        uint16 challengeEpochs;
        uint8  notifyFlags;
        uint8  primaryCipherLen;
        uint8  backupCipherLen;
        uint16 relayerKeyEpoch;
        SlowAnySizeArray<uint8, 208> primaryEncryptedContact;
        SlowAnySizeArray<uint8, 208> backupEncryptedContact;
    };
    struct createVault_output
    {
        uint8  status;
        uint64 vaultNonce;
        uint16 graceDeadlineEpoch;
    };
    struct createVault_locals
    {
        id          caller;
        sint64      reward;
        uint16      currentEpoch;
        sint64      cap;
        VaultRecord existingVault;
        bit         hadExisting;
        VaultRecord newVault;
        sint64      slotIdx;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(createVault)
    {
        setMemory(output, 0);
        locals.caller = qpi.invocator();
        locals.reward = qpi.invocationReward();
        locals.currentEpoch = qpi.epoch();

        if (locals.caller == NULL_ID)
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        locals.hadExisting = state.get().vaults.get(locals.caller, locals.existingVault);
        if (locals.hadExisting
            && (locals.existingVault.state == STATE_ALIVE
                || locals.existingVault.state == STATE_NUDGING
                || locals.existingVault.state == STATE_CLAIMABLE))
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_VAULT_EXISTS;
            return;
        }

        if (input.beneficiaryCommitHash == NULL_ID
            || input.graceEpochs < MIN_GRACE_EPOCHS
            || input.graceEpochs > MAX_GRACE_EPOCHS
            || input.nudgeEpochs < MIN_NUDGE_EPOCHS
            || input.nudgeEpochs > MAX_NUDGE_EPOCHS
            || input.challengeEpochs < MIN_CHALLENGE_EPOCHS
            || input.challengeEpochs > MAX_CHALLENGE_EPOCHS
            || locals.currentEpoch > QKEEP_MAX_EPOCH
            || uint16(input.primaryCipherLen) > MAX_CONTACT_CIPHERTEXT_BYTES
            || uint16(input.backupCipherLen) > MAX_CONTACT_CIPHERTEXT_BYTES)
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        if (locals.reward < MIN_VAULT_DEPOSIT_QU)
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_BELOW_MIN_DEPOSIT;
            return;
        }

        locals.cap = currentPerVaultCap(state.get().launchEpoch, locals.currentEpoch);
        if (locals.reward > locals.cap
            || locals.reward > CAP_UNCAPPED_QU - state.get().totalLockedQu)
        {
            qpi.transfer(locals.caller, locals.reward);
            output.status = QK_ERR_EXCEEDS_DEPOSIT_CAP;
            return;
        }

        setMemory(locals.newVault, 0);
        locals.newVault.principal = locals.caller;
        locals.newVault.beneficiaryCommitHash = input.beneficiaryCommitHash;
        locals.newVault.salt32 = input.salt32;
        locals.newVault.pendingBeneficiaryCommitHash = NULL_ID;
        locals.newVault.pendingSalt32 = NULL_ID;
        locals.newVault.revealedBeneficiary = NULL_ID;
        locals.newVault.balanceQu = locals.reward;
        locals.newVault.vaultNonce = locals.hadExisting ? (locals.existingVault.vaultNonce + 1ULL) : 1ULL;
        locals.newVault.createdEpoch = locals.currentEpoch;
        locals.newVault.lastHeartbeatEpoch = locals.currentEpoch;
        locals.newVault.graceEpochs = input.graceEpochs;
        locals.newVault.extraGraceEpochs = 0;
        locals.newVault.nudgeEpochs = input.nudgeEpochs;
        locals.newVault.challengeEpochs = input.challengeEpochs;
        locals.newVault.pendingBeneficiaryActivationEpoch = 0;
        locals.newVault.claimInitiatedEpoch = 0;
        locals.newVault.lastNudgeEpoch = 0;
        locals.newVault.lastNudgeTick = 0;
        locals.newVault.relayerKeyEpoch = input.relayerKeyEpoch;
        locals.newVault.state = STATE_ALIVE;
        locals.newVault.nudgeCount = 0;
        locals.newVault.notifyFlags = input.notifyFlags;
        locals.newVault.primaryCipherLen = input.primaryCipherLen;
        locals.newVault.backupCipherLen = input.backupCipherLen;
        locals.newVault.primaryEncryptedContact = input.primaryEncryptedContact;
        locals.newVault.backupEncryptedContact = input.backupEncryptedContact;

        locals.slotIdx = state.mut().vaults.set(locals.caller, locals.newVault);
        if (locals.slotIdx == NULL_INDEX)
        {
            qpi.transfer(locals.caller, locals.reward);
            output.status = QK_ERR_STORAGE_FULL;
            return;
        }

        state.mut().activeVaultCount += 1ULL;
        state.mut().totalLockedQu += locals.reward;

        output.status = QK_OK;
        output.vaultNonce = locals.newVault.vaultNonce;
        output.graceDeadlineEpoch = effectiveGraceDeadline(locals.newVault);
    }

    // -------------------------------------------------------------------------
    // 2. deposit (Procedure ID = 2)
    // -------------------------------------------------------------------------
    struct deposit_input
    {
    };
    struct deposit_output
    {
        uint8  status;
        sint64 newBalance;
        uint16 graceDeadlineEpoch;
    };
    struct deposit_locals
    {
        id          caller;
        sint64      reward;
        uint16      currentEpoch;
        sint64      cap;
        VaultRecord vault;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(deposit)
    {
        setMemory(output, 0);
        locals.caller = qpi.invocator();
        locals.reward = qpi.invocationReward();
        locals.currentEpoch = qpi.epoch();

        if (locals.caller == NULL_ID || !state.get().vaults.get(locals.caller, locals.vault)
            || locals.vault.principal != locals.caller
            || locals.vault.state == STATE_EMPTY)
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_NOT_PRINCIPAL;
            return;
        }

        if (locals.vault.state != STATE_ALIVE)
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        if (locals.reward <= 0 || locals.currentEpoch > QKEEP_MAX_EPOCH)
        {
            if (locals.reward > 0)
            {
                qpi.transfer(locals.caller, locals.reward);
            }
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        locals.cap = currentPerVaultCap(state.get().launchEpoch, locals.currentEpoch);
        if (locals.reward > locals.cap - locals.vault.balanceQu
            || locals.reward > CAP_UNCAPPED_QU - state.get().totalLockedQu)
        {
            qpi.transfer(locals.caller, locals.reward);
            output.status = QK_ERR_EXCEEDS_DEPOSIT_CAP;
            return;
        }

        resolveActiveBeneficiary(locals.vault, locals.currentEpoch);
        if (locals.vault.pendingBeneficiaryActivationEpoch != 0
            && locals.currentEpoch >= effectiveGraceDeadline(locals.vault))
        {
            locals.vault.pendingBeneficiaryCommitHash = NULL_ID;
            locals.vault.pendingSalt32 = NULL_ID;
            locals.vault.pendingBeneficiaryActivationEpoch = 0;
        }

        locals.vault.balanceQu += locals.reward;
        locals.vault.lastHeartbeatEpoch = locals.currentEpoch;
        locals.vault.extraGraceEpochs = 0;
        locals.vault.nudgeCount = 0;
        locals.vault.lastNudgeEpoch = 0;
        locals.vault.lastNudgeTick = 0;

        state.mut().vaults.replace(locals.caller, locals.vault);
        state.mut().totalLockedQu += locals.reward;

        output.status = QK_OK;
        output.newBalance = locals.vault.balanceQu;
        output.graceDeadlineEpoch = effectiveGraceDeadline(locals.vault);
    }

    // -------------------------------------------------------------------------
    // 3. heartbeat (Procedure ID = 3)
    // -------------------------------------------------------------------------
    struct heartbeat_input
    {
    };
    struct heartbeat_output
    {
        uint8  status;
        uint8  previousState;
        uint16 newGraceDeadlineEpoch;
    };
    struct heartbeat_locals
    {
        id                         caller;
        sint64                     reward;
        uint16                     currentEpoch;
        uint8                      prevState;
        VaultRecord                vault;
        emitOcNotification_input   ocInput;
        emitOcNotification_output  ocOutput;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(heartbeat)
    {
        setMemory(output, 0);
        locals.caller = qpi.invocator();
        locals.reward = qpi.invocationReward();
        locals.currentEpoch = qpi.epoch();

        if (locals.reward > 0)
        {
            qpi.transfer(locals.caller, locals.reward);
        }

        if (locals.caller == NULL_ID || !state.get().vaults.get(locals.caller, locals.vault)
            || locals.vault.principal != locals.caller
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_NOT_PRINCIPAL;
            return;
        }

        if (locals.vault.state != STATE_ALIVE
            && locals.vault.state != STATE_NUDGING
            && locals.vault.state != STATE_CLAIMABLE)
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        if (locals.currentEpoch > QKEEP_MAX_EPOCH)
        {
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        locals.prevState = locals.vault.state;

        resolveActiveBeneficiary(locals.vault, locals.currentEpoch);
        if (locals.vault.pendingBeneficiaryActivationEpoch != 0
            && (locals.prevState != STATE_ALIVE || locals.currentEpoch >= effectiveGraceDeadline(locals.vault)))
        {
            locals.vault.pendingBeneficiaryCommitHash = NULL_ID;
            locals.vault.pendingSalt32 = NULL_ID;
            locals.vault.pendingBeneficiaryActivationEpoch = 0;
        }

        locals.ocInput.vault = locals.vault;

        locals.vault.state = STATE_ALIVE;
        locals.vault.lastHeartbeatEpoch = locals.currentEpoch;
        locals.vault.extraGraceEpochs = 0;
        locals.vault.nudgeCount = 0;
        locals.vault.lastNudgeEpoch = 0;
        locals.vault.lastNudgeTick = 0;
        locals.vault.claimInitiatedEpoch = 0;
        locals.vault.revealedBeneficiary = NULL_ID;

        state.mut().vaults.replace(locals.caller, locals.vault);

        if (locals.prevState == STATE_CLAIMABLE)
        {
            locals.ocInput.stage = OC_STAGE_CLAIM_VETOED;
            locals.ocInput.reportedBalanceQu = locals.vault.balanceQu;
            locals.ocInput.nextDeadlineEpoch = effectiveGraceDeadline(locals.vault);
            CALL(emitOcNotification, locals.ocInput, locals.ocOutput);
        }

        output.status = QK_OK;
        output.previousState = locals.prevState;
        output.newGraceDeadlineEpoch = effectiveGraceDeadline(locals.vault);
    }

    // -------------------------------------------------------------------------
    // 4. extendGrace (Procedure ID = 4) — Vacation Mode
    // -------------------------------------------------------------------------
    struct extendGrace_input
    {
        uint16 extraEpochs;
    };
    struct extendGrace_output
    {
        uint8  status;
        uint16 effectiveGraceDeadlineEpoch;
    };
    struct extendGrace_locals
    {
        id          caller;
        sint64      reward;
        uint16      currentEpoch;
        uint8       prevState;
        VaultRecord vault;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(extendGrace)
    {
        setMemory(output, 0);
        locals.caller = qpi.invocator();
        locals.reward = qpi.invocationReward();
        locals.currentEpoch = qpi.epoch();

        if (locals.reward > 0)
        {
            qpi.transfer(locals.caller, locals.reward);
        }

        if (locals.caller == NULL_ID || !state.get().vaults.get(locals.caller, locals.vault)
            || locals.vault.principal != locals.caller
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_NOT_PRINCIPAL;
            return;
        }

        if (locals.vault.state != STATE_ALIVE && locals.vault.state != STATE_NUDGING)
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        if (input.extraEpochs < 1 || input.extraEpochs > MAX_VACATION_EPOCHS
            || locals.currentEpoch > QKEEP_MAX_EPOCH)
        {
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        locals.prevState = locals.vault.state;
        resolveActiveBeneficiary(locals.vault, locals.currentEpoch);
        if (locals.vault.pendingBeneficiaryActivationEpoch != 0
            && (locals.prevState != STATE_ALIVE || locals.currentEpoch >= effectiveGraceDeadline(locals.vault)))
        {
            locals.vault.pendingBeneficiaryCommitHash = NULL_ID;
            locals.vault.pendingSalt32 = NULL_ID;
            locals.vault.pendingBeneficiaryActivationEpoch = 0;
        }

        locals.vault.state = STATE_ALIVE;
        locals.vault.lastHeartbeatEpoch = locals.currentEpoch;
        locals.vault.extraGraceEpochs = input.extraEpochs;
        locals.vault.nudgeCount = 0;
        locals.vault.lastNudgeEpoch = 0;
        locals.vault.lastNudgeTick = 0;

        state.mut().vaults.replace(locals.caller, locals.vault);

        output.status = QK_OK;
        output.effectiveGraceDeadlineEpoch = effectiveGraceDeadline(locals.vault);
    }

    // -------------------------------------------------------------------------
    // 5. updateBeneficiary (Procedure ID = 5) — Delayed Activation
    // -------------------------------------------------------------------------
    struct updateBeneficiary_input
    {
        id     newBeneficiaryCommitHash;
        id     newSalt32;
        bit    updateContactBlobs;
        uint8  notifyFlags;
        uint8  primaryCipherLen;
        uint8  backupCipherLen;
        uint16 relayerKeyEpoch;
        SlowAnySizeArray<uint8, 208> primaryEncryptedContact;
        SlowAnySizeArray<uint8, 208> backupEncryptedContact;
    };
    struct updateBeneficiary_output
    {
        uint8  status;
        uint16 activationEpoch;
    };
    struct updateBeneficiary_locals
    {
        id          caller;
        sint64      reward;
        uint16      currentEpoch;
        uint16      delayEpochs;
        VaultRecord vault;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(updateBeneficiary)
    {
        setMemory(output, 0);
        locals.caller = qpi.invocator();
        locals.reward = qpi.invocationReward();
        locals.currentEpoch = qpi.epoch();

        if (locals.reward > 0)
        {
            qpi.transfer(locals.caller, locals.reward);
        }

        if (locals.caller == NULL_ID || !state.get().vaults.get(locals.caller, locals.vault)
            || locals.vault.principal != locals.caller
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_NOT_PRINCIPAL;
            return;
        }

        if (locals.vault.state != STATE_ALIVE
            || locals.currentEpoch >= effectiveGraceDeadline(locals.vault))
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        if (input.newBeneficiaryCommitHash == NULL_ID
            || locals.currentEpoch > QKEEP_MAX_EPOCH
            || (input.updateContactBlobs
                && (uint16(input.primaryCipherLen) > MAX_CONTACT_CIPHERTEXT_BYTES
                    || uint16(input.backupCipherLen) > MAX_CONTACT_CIPHERTEXT_BYTES)))
        {
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        resolveActiveBeneficiary(locals.vault, locals.currentEpoch);

        locals.delayEpochs = div<uint16>(locals.vault.graceEpochs, uint16(2));
        if (locals.delayEpochs < 1)
        {
            locals.delayEpochs = 1;
        }

        locals.vault.pendingBeneficiaryCommitHash = input.newBeneficiaryCommitHash;
        locals.vault.pendingSalt32 = input.newSalt32;
        locals.vault.pendingBeneficiaryActivationEpoch = uint16(locals.currentEpoch + locals.delayEpochs);

        if (input.updateContactBlobs)
        {
            locals.vault.notifyFlags = input.notifyFlags;
            locals.vault.primaryCipherLen = input.primaryCipherLen;
            locals.vault.backupCipherLen = input.backupCipherLen;
            locals.vault.relayerKeyEpoch = input.relayerKeyEpoch;
            locals.vault.primaryEncryptedContact = input.primaryEncryptedContact;
            locals.vault.backupEncryptedContact = input.backupEncryptedContact;
        }

        state.mut().vaults.replace(locals.caller, locals.vault);

        output.status = QK_OK;
        output.activationEpoch = locals.vault.pendingBeneficiaryActivationEpoch;
    }

    // -------------------------------------------------------------------------
    // 6. triggerNudge (Procedure ID = 6)
    // -------------------------------------------------------------------------
    struct triggerNudge_input
    {
        id principal;
    };
    struct triggerNudge_output
    {
        uint8  status;
        uint8  emittedNudgeStage;
        uint16 claimOpenEpoch;
    };
    struct triggerNudge_locals
    {
        sint64                     reward;
        uint16                     currentEpoch;
        uint32                     currentTick;
        uint16                     graceEnd;
        uint32                     tickDelta;
        bit                        eligible;
        VaultRecord                vault;
        emitOcNotification_input   ocInput;
        emitOcNotification_output  ocOutput;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(triggerNudge)
    {
        setMemory(output, 0);
        locals.reward = qpi.invocationReward();
        if (locals.reward > 0)
        {
            qpi.transfer(qpi.invocator(), locals.reward);
        }

        if (input.principal == NULL_ID)
        {
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        if (!state.get().vaults.get(input.principal, locals.vault)
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_VAULT_NOT_FOUND;
            return;
        }

        if (locals.vault.state != STATE_ALIVE && locals.vault.state != STATE_NUDGING)
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        locals.currentEpoch = qpi.epoch();
        locals.currentTick = qpi.tick();
        resolveActiveBeneficiary(locals.vault, locals.currentEpoch);

        locals.graceEnd = effectiveGraceDeadline(locals.vault);
        if (locals.currentEpoch < locals.graceEnd)
        {
            output.status = QK_ERR_TOO_EARLY;
            return;
        }

        if (locals.vault.nudgeCount >= QKEEP_MAX_NUDGES)
        {
            output.status = QK_ERR_MAX_NUDGES_REACHED;
            return;
        }

        locals.eligible = false;
        locals.tickDelta = locals.currentTick - locals.vault.lastNudgeTick;

        if (locals.vault.nudgeCount == 0)
        {
            locals.eligible = true;
        }
        else if (locals.vault.nudgeCount == 1)
        {
            if ((locals.currentEpoch == locals.vault.lastNudgeEpoch
                    && locals.tickDelta >= (2U * NUDGE_MIN_TICK_SPACING))
                || (locals.currentEpoch > locals.vault.lastNudgeEpoch
                    && locals.tickDelta >= NUDGE_MIN_TICK_SPACING))
            {
                locals.eligible = true;
            }
        }
        else if (locals.vault.nudgeCount == 2)
        {
            if (locals.currentEpoch >= uint16(locals.graceEnd + 1)
                && (locals.tickDelta >= NUDGE_MIN_TICK_SPACING
                    || locals.currentEpoch > locals.vault.lastNudgeEpoch))
            {
                locals.eligible = true;
            }
        }

        if (!locals.eligible)
        {
            output.status = QK_ERR_TOO_EARLY;
            return;
        }

        locals.vault.state = STATE_NUDGING;
        locals.vault.nudgeCount = uint8(locals.vault.nudgeCount + 1);
        locals.vault.lastNudgeEpoch = locals.currentEpoch;
        locals.vault.lastNudgeTick = locals.currentTick;

        state.mut().vaults.replace(input.principal, locals.vault);

        locals.ocInput.vault = locals.vault;
        locals.ocInput.stage = locals.vault.nudgeCount;
        locals.ocInput.reportedBalanceQu = locals.vault.balanceQu;
        locals.ocInput.nextDeadlineEpoch = claimOpenEpoch(locals.vault);
        CALL(emitOcNotification, locals.ocInput, locals.ocOutput);

        output.status = QK_OK;
        output.emittedNudgeStage = locals.vault.nudgeCount;
        output.claimOpenEpoch = claimOpenEpoch(locals.vault);
    }

    // -------------------------------------------------------------------------
    // 7. initiateClaim (Procedure ID = 7)
    // -------------------------------------------------------------------------
    struct initiateClaim_input
    {
        id               principal;
        id               beneficiaryId;
        Array<uint8, 32> salt;
    };
    struct initiateClaim_output
    {
        uint8  status;
        uint16 finalizeEligibleEpoch;
    };
    struct initiateClaim_locals
    {
        sint64                     reward;
        uint16                     currentEpoch;
        VaultRecord                vault;
        HeirCommitPreimage         preimage;
        id                         computedCommit;
        emitOcNotification_input   ocInput;
        emitOcNotification_output  ocOutput;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(initiateClaim)
    {
        setMemory(output, 0);
        locals.reward = qpi.invocationReward();
        if (locals.reward > 0)
        {
            qpi.transfer(qpi.invocator(), locals.reward);
        }

        if (input.principal == NULL_ID || input.beneficiaryId == NULL_ID)
        {
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        if (!state.get().vaults.get(input.principal, locals.vault)
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_VAULT_NOT_FOUND;
            return;
        }

        if (locals.vault.state != STATE_ALIVE && locals.vault.state != STATE_NUDGING)
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        locals.currentEpoch = qpi.epoch();
        resolveActiveBeneficiary(locals.vault, locals.currentEpoch);

        if (locals.currentEpoch < claimOpenEpoch(locals.vault))
        {
            output.status = QK_ERR_TOO_EARLY;
            return;
        }

        populateHeirPreimage(locals.preimage, input.principal, input.beneficiaryId, input.salt);
        locals.computedCommit = qpi.K12(locals.preimage);
        if (locals.computedCommit != locals.vault.beneficiaryCommitHash)
        {
            output.status = QK_ERR_COMMIT_MISMATCH;
            return;
        }

        locals.vault.state = STATE_CLAIMABLE;
        locals.vault.revealedBeneficiary = input.beneficiaryId;
        locals.vault.claimInitiatedEpoch = locals.currentEpoch;

        state.mut().vaults.replace(input.principal, locals.vault);

        locals.ocInput.vault = locals.vault;
        locals.ocInput.stage = OC_STAGE_CLAIM_INITIATED;
        locals.ocInput.reportedBalanceQu = locals.vault.balanceQu;
        locals.ocInput.nextDeadlineEpoch = uint16(locals.currentEpoch + locals.vault.challengeEpochs);
        CALL(emitOcNotification, locals.ocInput, locals.ocOutput);

        output.status = QK_OK;
        output.finalizeEligibleEpoch = uint16(locals.currentEpoch + locals.vault.challengeEpochs);
    }

    // -------------------------------------------------------------------------
    // 8. finalizeClaim (Procedure ID = 8)
    // -------------------------------------------------------------------------
    struct finalizeClaim_input
    {
        id principal;
    };
    struct finalizeClaim_output
    {
        uint8  status;
        id     paidBeneficiary;
        sint64 netPayoutQu;
        sint64 feeQu;
    };
    struct finalizeClaim_locals
    {
        sint64                     reward;
        uint16                     currentEpoch;
        uint16                     eligibleEpoch;
        sint64                     grossBalance;
        sint64                     feeQu;
        sint64                     netPayoutQu;
        sint64                     dividendPool;
        sint64                     perShareQu;
        sint64                     distributedQu;
        bit                        dividendPaid;
        VaultRecord                vault;
        VaultRecord                ocSnapshot;
        emitOcNotification_input   ocInput;
        emitOcNotification_output  ocOutput;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(finalizeClaim)
    {
        setMemory(output, 0);
        locals.reward = qpi.invocationReward();
        if (locals.reward > 0)
        {
            qpi.transfer(qpi.invocator(), locals.reward);
        }

        if (input.principal == NULL_ID)
        {
            output.status = QK_ERR_INVALID_PARAMS;
            return;
        }

        if (!state.get().vaults.get(input.principal, locals.vault)
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_VAULT_NOT_FOUND;
            return;
        }

        if (locals.vault.state != STATE_CLAIMABLE)
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        locals.currentEpoch = qpi.epoch();
        locals.eligibleEpoch = uint16(locals.vault.claimInitiatedEpoch + locals.vault.challengeEpochs);
        if (locals.currentEpoch < locals.eligibleEpoch)
        {
            output.status = QK_ERR_TOO_EARLY;
            return;
        }

        locals.grossBalance = locals.vault.balanceQu;
        locals.feeQu = div<sint64>(locals.grossBalance * CLAIM_FEE_BPS, QKEEP_BPS_DENOMINATOR);
        locals.netPayoutQu = locals.grossBalance - locals.feeQu;

        locals.dividendPool = locals.feeQu + state.get().accumulatedFeeRemainderQu;
        locals.perShareQu = div<sint64>(locals.dividendPool, sint64(NUMBER_OF_COMPUTORS));
        locals.distributedQu = locals.perShareQu * sint64(NUMBER_OF_COMPUTORS);

        locals.ocSnapshot = locals.vault;

        // Effects before external interactions (CEI)
        locals.vault.balanceQu = 0;
        locals.vault.state = STATE_CLAIMED;
        state.mut().vaults.replace(input.principal, locals.vault);

        state.mut().activeVaultCount -= 1ULL;
        state.mut().totalLockedQu -= locals.grossBalance;
        state.mut().totalClaimedQu += locals.netPayoutQu;
        state.mut().accumulatedFeeRemainderQu = locals.dividendPool - locals.distributedQu;
        state.mut().totalDividendsDistributedQu += locals.distributedQu;

        // Interactions
        if (locals.perShareQu > 0)
        {
            locals.dividendPaid = qpi.distributeDividends(locals.perShareQu);
            if (!locals.dividendPaid)
            {
                state.mut().accumulatedFeeRemainderQu = locals.dividendPool;
                state.mut().totalDividendsDistributedQu -= locals.distributedQu;
            }
        }

        if (locals.netPayoutQu > 0)
        {
            qpi.transfer(locals.ocSnapshot.revealedBeneficiary, locals.netPayoutQu);
        }

        locals.ocInput.vault = locals.ocSnapshot;
        locals.ocInput.stage = OC_STAGE_CLAIM_FINALIZED;
        locals.ocInput.reportedBalanceQu = locals.netPayoutQu;
        locals.ocInput.nextDeadlineEpoch = locals.currentEpoch;
        CALL(emitOcNotification, locals.ocInput, locals.ocOutput);

        output.status = QK_OK;
        output.paidBeneficiary = locals.ocSnapshot.revealedBeneficiary;
        output.netPayoutQu = locals.netPayoutQu;
        output.feeQu = locals.feeQu;
    }

    // -------------------------------------------------------------------------
    // 9. cancelAndWithdraw (Procedure ID = 9)
    // -------------------------------------------------------------------------
    struct cancelAndWithdraw_input
    {
    };
    struct cancelAndWithdraw_output
    {
        uint8  status;
        sint64 refundedQu;
    };
    struct cancelAndWithdraw_locals
    {
        id                         caller;
        sint64                     reward;
        uint8                      prevState;
        sint64                     refundAmount;
        VaultRecord                vault;
        VaultRecord                ocSnapshot;
        emitOcNotification_input   ocInput;
        emitOcNotification_output  ocOutput;
    };
    PUBLIC_PROCEDURE_WITH_LOCALS(cancelAndWithdraw)
    {
        setMemory(output, 0);
        locals.caller = qpi.invocator();
        locals.reward = qpi.invocationReward();

        if (locals.reward > 0)
        {
            qpi.transfer(locals.caller, locals.reward);
        }

        if (locals.caller == NULL_ID || !state.get().vaults.get(locals.caller, locals.vault)
            || locals.vault.principal != locals.caller
            || locals.vault.state == STATE_EMPTY)
        {
            output.status = QK_ERR_NOT_PRINCIPAL;
            return;
        }

        if ((locals.vault.state != STATE_ALIVE
                && locals.vault.state != STATE_NUDGING
                && locals.vault.state != STATE_CLAIMABLE)
            || locals.vault.balanceQu <= 0)
        {
            output.status = QK_ERR_INVALID_STATE;
            return;
        }

        locals.prevState = locals.vault.state;
        locals.refundAmount = locals.vault.balanceQu;
        locals.ocSnapshot = locals.vault;

        // Effects before external interactions (CEI)
        locals.vault.balanceQu = 0;
        locals.vault.state = STATE_VETOED_RESET;
        locals.vault.extraGraceEpochs = 0;
        locals.vault.nudgeCount = 0;
        locals.vault.lastNudgeEpoch = 0;
        locals.vault.lastNudgeTick = 0;
        locals.vault.claimInitiatedEpoch = 0;
        locals.vault.pendingBeneficiaryCommitHash = NULL_ID;
        locals.vault.pendingSalt32 = NULL_ID;
        locals.vault.pendingBeneficiaryActivationEpoch = 0;
        locals.vault.revealedBeneficiary = NULL_ID;

        state.mut().vaults.replace(locals.caller, locals.vault);
        state.mut().activeVaultCount -= 1ULL;
        state.mut().totalLockedQu -= locals.refundAmount;

        // Interactions
        qpi.transfer(locals.caller, locals.refundAmount);

        if (locals.prevState == STATE_CLAIMABLE)
        {
            locals.ocInput.vault = locals.ocSnapshot;
            locals.ocInput.stage = OC_STAGE_CLAIM_VETOED;
            locals.ocInput.reportedBalanceQu = 0;
            locals.ocInput.nextDeadlineEpoch = qpi.epoch();
            CALL(emitOcNotification, locals.ocInput, locals.ocOutput);
        }

        output.status = QK_OK;
        output.refundedQu = locals.refundAmount;
    }

    // -------------------------------------------------------------------------
    // Read-Only Functions (PUBLIC_FUNCTION)
    // -------------------------------------------------------------------------
    struct getVault_input
    {
        id principal;
    };
    struct getVault_output
    {
        uint8  found;
        uint8  state;
        uint64 vaultNonce;
        sint64 balanceQu;
        uint16 createdEpoch;
        uint16 lastHeartbeatEpoch;
        uint16 graceEpochs;
        uint16 extraGraceEpochs;
        uint16 nudgeEpochs;
        uint16 challengeEpochs;
        uint16 effectiveGraceDeadlineEpoch;
        uint16 claimOpenEpoch;
        uint16 claimFinalizeEpoch;
        uint8  nudgeCount;
        uint16 lastNudgeEpoch;
        uint32 lastNudgeTick;
        id     activeBeneficiaryCommitHash;
        id     pendingBeneficiaryCommitHash;
        uint16 pendingBeneficiaryActivationEpoch;
        id     revealedBeneficiary;
    };
    struct getVault_locals
    {
        VaultRecord vault;
    };
    PUBLIC_FUNCTION_WITH_LOCALS(getVault)
    {
        setMemory(output, 0);
        if (input.principal == NULL_ID || !state.get().vaults.get(input.principal, locals.vault)
            || locals.vault.state == STATE_EMPTY)
        {
            output.found = 0;
            return;
        }

        resolveActiveBeneficiary(locals.vault, qpi.epoch());

        output.found = 1;
        output.state = locals.vault.state;
        output.vaultNonce = locals.vault.vaultNonce;
        output.balanceQu = locals.vault.balanceQu;
        output.createdEpoch = locals.vault.createdEpoch;
        output.lastHeartbeatEpoch = locals.vault.lastHeartbeatEpoch;
        output.graceEpochs = locals.vault.graceEpochs;
        output.extraGraceEpochs = locals.vault.extraGraceEpochs;
        output.nudgeEpochs = locals.vault.nudgeEpochs;
        output.challengeEpochs = locals.vault.challengeEpochs;
        output.effectiveGraceDeadlineEpoch = effectiveGraceDeadline(locals.vault);
        output.claimOpenEpoch = claimOpenEpoch(locals.vault);
        output.claimFinalizeEpoch = claimFinalizeEpoch(locals.vault);
        output.nudgeCount = locals.vault.nudgeCount;
        output.lastNudgeEpoch = locals.vault.lastNudgeEpoch;
        output.lastNudgeTick = locals.vault.lastNudgeTick;
        output.activeBeneficiaryCommitHash = locals.vault.beneficiaryCommitHash;
        output.pendingBeneficiaryCommitHash = locals.vault.pendingBeneficiaryCommitHash;
        output.pendingBeneficiaryActivationEpoch = locals.vault.pendingBeneficiaryActivationEpoch;
        if (locals.vault.state == STATE_CLAIMABLE || locals.vault.state == STATE_CLAIMED)
        {
            output.revealedBeneficiary = locals.vault.revealedBeneficiary;
        }
        else
        {
            output.revealedBeneficiary = NULL_ID;
        }
    }

    struct getVaultContactBlobs_input
    {
        id principal;
    };
    struct getVaultContactBlobs_output
    {
        uint8  found;
        uint8  notifyFlags;
        uint8  primaryCipherLen;
        uint8  backupCipherLen;
        uint16 relayerKeyEpoch;
        SlowAnySizeArray<uint8, 208> primaryEncryptedContact;
        SlowAnySizeArray<uint8, 208> backupEncryptedContact;
    };
    struct getVaultContactBlobs_locals
    {
        VaultRecord vault;
    };
    PUBLIC_FUNCTION_WITH_LOCALS(getVaultContactBlobs)
    {
        setMemory(output, 0);
        if (input.principal == NULL_ID || !state.get().vaults.get(input.principal, locals.vault)
            || locals.vault.state == STATE_EMPTY)
        {
            output.found = 0;
            return;
        }

        output.found = 1;
        output.notifyFlags = locals.vault.notifyFlags;
        output.primaryCipherLen = locals.vault.primaryCipherLen;
        output.backupCipherLen = locals.vault.backupCipherLen;
        output.relayerKeyEpoch = locals.vault.relayerKeyEpoch;
        output.primaryEncryptedContact = locals.vault.primaryEncryptedContact;
        output.backupEncryptedContact = locals.vault.backupEncryptedContact;
    }

    struct getProtocolStats_input
    {
    };
    struct getProtocolStats_output
    {
        uint16 launchEpoch;
        uint16 currentEpoch;
        sint64 currentPerVaultCapQu;
        uint64 activeVaultCount;
        sint64 totalLockedQu;
        sint64 totalClaimedQu;
        sint64 totalDividendsDistributedQu;
        sint64 accumulatedFeeRemainderQu;
    };
    PUBLIC_FUNCTION(getProtocolStats)
    {
        setMemory(output, 0);
        output.launchEpoch = state.get().launchEpoch;
        output.currentEpoch = qpi.epoch();
        output.currentPerVaultCapQu = currentPerVaultCap(state.get().launchEpoch, qpi.epoch());
        output.activeVaultCount = state.get().activeVaultCount;
        output.totalLockedQu = state.get().totalLockedQu;
        output.totalClaimedQu = state.get().totalClaimedQu;
        output.totalDividendsDistributedQu = state.get().totalDividendsDistributedQu;
        output.accumulatedFeeRemainderQu = state.get().accumulatedFeeRemainderQu;
    }

    struct getHeirCommitment_input
    {
        id principal;
    };
    struct getHeirCommitment_output
    {
        uint8  found;
        uint8  state;
        id     activeBeneficiaryCommitHash;
        id     pendingBeneficiaryCommitHash;
        uint16 pendingBeneficiaryActivationEpoch;
        id     revealedBeneficiary;
        // Kit-recovery material: enough to rebuild the heir kit JSON from chain state.
        id     salt32;
        id     pendingSalt32;
        uint16 graceEpochs;
        uint16 nudgeEpochs;
        uint16 challengeEpochs;
    };
    struct getHeirCommitment_locals
    {
        VaultRecord vault;
    };
    PUBLIC_FUNCTION_WITH_LOCALS(getHeirCommitment)
    {
        setMemory(output, 0);
        if (input.principal == NULL_ID || !state.get().vaults.get(input.principal, locals.vault)
            || locals.vault.state == STATE_EMPTY)
        {
            output.found = 0;
            return;
        }

        resolveActiveBeneficiary(locals.vault, qpi.epoch());

        output.found = 1;
        output.state = locals.vault.state;
        output.activeBeneficiaryCommitHash = locals.vault.beneficiaryCommitHash;
        output.pendingBeneficiaryCommitHash = locals.vault.pendingBeneficiaryCommitHash;
        output.pendingBeneficiaryActivationEpoch = locals.vault.pendingBeneficiaryActivationEpoch;
        if (locals.vault.state == STATE_CLAIMABLE || locals.vault.state == STATE_CLAIMED)
        {
            output.revealedBeneficiary = locals.vault.revealedBeneficiary;
        }
        else
        {
            output.revealedBeneficiary = NULL_ID;
        }

        // Kit-recovery material for re-downloading a lost heir kit (v0.2 UX).
        output.salt32 = locals.vault.salt32;
        output.pendingSalt32 = locals.vault.pendingSalt32;
        output.graceEpochs = locals.vault.graceEpochs;
        output.nudgeEpochs = locals.vault.nudgeEpochs;
        output.challengeEpochs = locals.vault.challengeEpochs;
    }

    REGISTER_USER_FUNCTIONS_AND_PROCEDURES()
    {
        REGISTER_USER_PROCEDURE(createVault,       1);
        REGISTER_USER_PROCEDURE(deposit,           2);
        REGISTER_USER_PROCEDURE(heartbeat,         3);
        REGISTER_USER_PROCEDURE(extendGrace,       4);
        REGISTER_USER_PROCEDURE(updateBeneficiary, 5);
        REGISTER_USER_PROCEDURE(triggerNudge,      6);
        REGISTER_USER_PROCEDURE(initiateClaim,     7);
        REGISTER_USER_PROCEDURE(finalizeClaim,     8);
        REGISTER_USER_PROCEDURE(cancelAndWithdraw, 9);

        REGISTER_USER_FUNCTION(getVault,             1);
        REGISTER_USER_FUNCTION(getVaultContactBlobs, 2);
        REGISTER_USER_FUNCTION(getProtocolStats,     3);
        REGISTER_USER_FUNCTION(getHeirCommitment,    4);
    }

    INITIALIZE()
    {
        state.mut().vaults.reset();
        state.mut().launchEpoch = qpi.epoch();
        state.mut().activeVaultCount = 0;
        state.mut().totalLockedQu = 0;
        state.mut().totalClaimedQu = 0;
        state.mut().totalDividendsDistributedQu = 0;
        state.mut().accumulatedFeeRemainderQu = 0;
    }

    BEGIN_EPOCH()
    {
    }

    END_EPOCH()
    {
        state.mut().vaults.cleanupIfNeeded(50);
    }

    BEGIN_TICK()
    {
    }

    END_TICK()
    {
    }

    PRE_ACQUIRE_SHARES()
    {
    }

    POST_ACQUIRE_SHARES()
    {
    }

    PRE_RELEASE_SHARES()
    {
    }

    POST_RELEASE_SHARES()
    {
    }

    POST_INCOMING_TRANSFER()
    {
    }

    EXPAND()
    {
    }
};
