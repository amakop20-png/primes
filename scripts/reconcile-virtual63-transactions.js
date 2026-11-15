/**
 * scripts/reconcile-virtual63-transactions.js
 * Phase 9: Locate and reconcile affected ₦3,600 USA WhatsApp virtual63 transactions.
 *
 * Follows all 10 mandatory audit steps:
 *  1. Retrieve internal database record.
 *  2. Inspect wallet ledger entries.
 *  3. Inspect Five SIM provider logs.
 *  4. Check provider activation history.
 *  5. Determine whether an activation exists.
 *  6. Verify whether a number was allocated.
 *  7. Check whether the activation is still active.
 *  8. Check whether the activation was cancelled or expired.
 *  9. Establish whether the customer received the number.
 * 10. Determine and execute the correct transaction and wallet outcome (never deleting records).
 */

require('dotenv').config();
const db = require('../db');
const fivesim = require('../fivesim');

async function findAffectedVirtual63Transactions() {
  const allTxs = await db.getAdminTransactions({ limit: 500 });
  const allOrdersRes = await db.getAdminOrders({ limit: 500 });
  const allOrders = allOrdersRes?.orders || [];

  const affected = allTxs.filter(tx => {
    const amt = Math.abs(parseFloat(tx.amount) || 0);
    const op = String(tx.operator || '').toLowerCase();
    const srv = String(tx.service || tx.reason || '').toLowerCase();
    const st = String(tx.internalStatus || tx.status || '').toUpperCase();
    return (
      amt === 3600 ||
      op === 'virtual63' ||
      (srv.includes('whatsapp') && (amt === 3600 || st === 'UNKNOWN'))
    );
  });

  return { affected, allTxs, allOrders };
}

async function auditAndReconcileTransaction(tx, allTxs, allOrders) {
  const ref = tx.reference || tx.id;
  const userId = tx.userId || tx.user;
  const matchedOrder = allOrders.find(
    o => String(o.reference) === String(ref) || String(o.transactionId) === String(tx.id) || (tx.activationId && String(o.orderId) === String(tx.activationId))
  );

  // Step 2: Inspect wallet ledger entries for this user/reference
  const userLedger = allTxs.filter(t => String(t.userId || t.user) === String(userId));
  const relatedRefunds = userLedger.filter(
    t => String(t.reference) === `REFUND-${ref}` || (String(t.reason || '').includes(ref) && String(t.type).toLowerCase() === 'credit')
  );

  // Step 3: Inspect stored Five SIM provider logs
  const storedProviderResponse = tx.providerResponse || matchedOrder?.providerResponse || null;
  const storedProviderStatus = tx.providerStatus || matchedOrder?.providerStatus || null;
  const storedHttpStatus = tx.httpStatus || matchedOrder?.httpStatus || null;

  // Step 4: Check Five SIM provider activation history
  let historyMatch = null;
  let historyCheckError = null;
  try {
    const historyRes = await fivesim.getOrdersHistory('activation', 100);
    if (historyRes.ok && Array.isArray(historyRes.orders)) {
      const txCreatedMs = new Date(tx.createdAt || Date.now()).getTime();
      historyMatch = historyRes.orders.find(ho => {
        if (tx.activationId && String(ho.id) === String(tx.activationId)) return true;
        const hoTime = ho.created_at ? new Date(ho.created_at).getTime() : 0;
        const timeDiff = Math.abs(hoTime - txCreatedMs);
        return (
          String(ho.country || '').toLowerCase() === String(tx.country || 'usa').toLowerCase() &&
          String(ho.product || '').toLowerCase() === String(tx.service || 'whatsapp').toLowerCase() &&
          String(ho.operator || '').toLowerCase() === String(tx.operator || 'virtual63').toLowerCase() &&
          timeDiff <= 5 * 60 * 1000
        );
      }) || null;
    } else {
      historyCheckError = historyRes.errorMessage || `HTTP ${historyRes.httpStatus}`;
    }
  } catch (err) {
    historyCheckError = err.message;
  }

  // Execute authoritative reconciliation in db.js
  const reconciliationOutcome = await db.reconcileSingleTransaction(ref);

  // Fetch updated record after reconciliation
  const updatedTx = await db.getTransactionByIdOrRef(ref);
  const currentBalance = userId ? await db.getWalletBalance(userId, 'NGN') : null;

  const hasActivation = Boolean(updatedTx?.activationId || historyMatch?.id);
  const allocatedPhone = updatedTx?.phone || historyMatch?.phone || null;
  const hasValidPhone = db.isValidPhoneNumber(allocatedPhone);
  const providerStatusNow = updatedTx?.providerStatus || historyMatch?.status || storedProviderStatus || 'NONE';
  const isStillActive = ['PENDING', 'RECEIVED', 'ACTIVE'].includes(String(providerStatusNow).toUpperCase()) && hasValidPhone;
  const isCancelledOrExpired = ['CANCELED', 'CANCELLED', 'TIMEOUT', 'EXPIRED', 'BANNED', 'NO_ACTIVATION_FOUND'].includes(String(providerStatusNow).toUpperCase());
  const customerReceivedNumber = Boolean(hasValidPhone && updatedTx?.status === 'SUCCESSFUL');

  return {
    step1_internalRecord: {
      id: tx.id,
      reference: ref,
      userId,
      country: tx.country || 'usa',
      service: tx.service || 'whatsapp',
      operator: tx.operator || 'virtual63',
      amount: tx.amount,
      initialStatus: tx.internalStatus || tx.status,
      initialRefundStatus: tx.refundStatus
    },
    step2_walletLedgerEntries: {
      totalUserLedgerEntries: userLedger.length,
      existingRefundEntriesCount: relatedRefunds.length,
      currentWalletBalanceNGN: currentBalance
    },
    step3_providerLogs: {
      httpStatus: storedHttpStatus,
      providerStatus: storedProviderStatus,
      sanitizedProviderResponse: storedProviderResponse
    },
    step4_providerActivationHistory: {
      checked: historyCheckError === null,
      error: historyCheckError,
      matchedProviderOrder: historyMatch ? fivesim.sanitizeProviderResponse(historyMatch) : null
    },
    step5_activationExists: hasActivation,
    step6_numberAllocated: hasValidPhone ? allocatedPhone : null,
    step7_isActivationStillActive: isStillActive,
    step8_isCancelledOrExpired: isCancelledOrExpired,
    step9_customerReceivedNumber: customerReceivedNumber,
    step10_finalOutcome: {
      reconciled: reconciliationOutcome?.reconciled || false,
      finalInternalStatus: updatedTx?.internalStatus || updatedTx?.status || reconciliationOutcome?.status,
      finalRefundStatus: updatedTx?.refundStatus || 'NONE',
      refunded: Boolean(reconciliationOutcome?.refunded || updatedTx?.refundStatus === 'REFUNDED'),
      reason: reconciliationOutcome?.reason || 'Completed'
    }
  };
}

async function runReconciliationCli() {
  await db.initDb();
  const { affected, allTxs, allOrders } = await findAffectedVirtual63Transactions();
  console.log(`[Phase 9 Reconciliation] Found ${affected.length} matching transaction(s).`);

  const reports = [];
  for (const tx of affected) {
    const report = await auditAndReconcileTransaction(tx, allTxs, allOrders);
    reports.push(report);
  }
  console.log(JSON.stringify(reports, null, 2));
  return reports;
}

if (require.main === module) {
  runReconciliationCli()
    .then(() => process.exit(0))
    .catch(err => {
      console.error('[Phase 9 Reconciliation Error]:', err);
      process.exit(1);
    });
}

module.exports = {
  findAffectedVirtual63Transactions,
  auditAndReconcileTransaction,
  runReconciliationCli
};
