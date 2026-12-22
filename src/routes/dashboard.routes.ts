import { afterCall, markReviewAsked } from '../services/afterCall';
import { Router } from 'express';
import {
  getActionQueue,
  getCashFlowInsights,
  getCommandCenter,
  getCustomerIntelligence,
  getDashboardInsights,
  getDashboardOverview,
  getDailyKPIs,
  getDailyTasks,
  getFinancialIntelligence,
  getFinanceOverview,
  getOpportunityScore,
  getProfitLeakage,
  getProductIntelligence,
  getRecentInvoices,
  getRecentPayments,
  getSeasonalityIntelligence,
  getRecallTasks,
  markRecallSent,
  snoozeRecall,
  logRecallOutcome,
  setRecallPreference,
} from '../controllers/dashboard.controller';
import { listCounterPayouts } from '../controllers/expenseLedger.controller';
import { createManualCall, deleteManualCall, getManualCalls, manualCallOutcome } from '../controllers/manualCall.controller';

const router = Router();

router.get('/counter-payouts',  listCounterPayouts);
router.get('/daily',            getDailyKPIs);
router.get('/daily-tasks',      getDailyTasks);
router.get('/recalls',          getRecallTasks);
router.post('/recalls/mark-sent', markRecallSent);
router.post('/recalls/snooze',  snoozeRecall);
router.post('/recalls/outcome', logRecallOutcome);
router.post('/recalls/preference', setRecallPreference);
router.get('/recalls/after-call/:id', (req, res, next) => void afterCall(String(req.params.id)).then((r) => res.json(r)).catch(next));
router.post('/recalls/after-call/:id/review-asked', (req, res, next) => void markReviewAsked(String(req.params.id)).then((r) => res.json(r)).catch(next));
router.get('/recalls/manual', getManualCalls);
router.post('/recalls/manual', createManualCall);
router.post('/recalls/manual/:id/outcome', manualCallOutcome);
router.delete('/recalls/manual/:id', deleteManualCall);
router.get('/opportunity-score', getOpportunityScore);
router.get('/profit-leakage',   getProfitLeakage);
router.get('/command-center',   getCommandCenter);
router.get('/overview',         getDashboardOverview);
router.get('/insights',         getDashboardInsights);
router.get('/customer-intelligence', getCustomerIntelligence);
router.get('/product-intelligence',  getProductIntelligence);
router.get('/seasonality',      getSeasonalityIntelligence);
router.get('/financial-intelligence', getFinancialIntelligence);
router.get('/action-queue',     getActionQueue);
router.get('/cashflow',         getCashFlowInsights);
router.get('/recent-invoices',  getRecentInvoices);
router.get('/recent-payments',  getRecentPayments);
router.get('/finance-overview', getFinanceOverview);

export default router;
