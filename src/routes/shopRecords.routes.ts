import { Request, Response, NextFunction, Router } from 'express';
import { changeStockCount, getStockCounts, listDayCloses, saveDayClose } from '../services/shopRecords';
import { applyStockCount, listStockFixes } from '../services/stockFix';

const run = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await work(req));
  } catch (err: any) {
    if (err?.status === 400) res.status(400).json({ message: err.message });
    else next(err);
  }
};

// Admin-only (not staff areas in middleware/accessPolicy.ts).
export const dayCloseRoutes = Router();
dayCloseRoutes.get('/', run((req) => listDayCloses(Number(req.query.limit) || 60)));
dayCloseRoutes.put('/:day', run((req) => saveDayClose(req.params.day, req.body, (req as any).user?.email)));

export const stockCountRoutes = Router();
stockCountRoutes.get('/', run(() => getStockCounts()));
stockCountRoutes.get('/fixes', run((req) => listStockFixes(Number(req.query.limit) || 30)));
stockCountRoutes.post('/:kind/apply', run((req) => applyStockCount(req.params.kind, req.body, (req as any).user?.email)));
stockCountRoutes.patch('/:kind', run((req) => changeStockCount(req.params.kind, req.body)));
