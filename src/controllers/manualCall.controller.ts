import { Request, Response, NextFunction } from 'express';
import { addManualCall, listManualCalls, logManualOutcome, removeManualCall, type ManualOutcome } from '../services/manualCalls';

const send = (res: Response, next: NextFunction) => (err: any) => {
  if (err?.status) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  next(err);
};

// GET /api/dashboard/recalls/manual
export const getManualCalls = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await listManualCalls());
  } catch (err) {
    send(res, next)(err);
  }
};

// POST /api/dashboard/recalls/manual { customerId?, name?, phone?, reason, note?, dueDay }
export const createManualCall = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { customerId, name, phone, reason, note, dueDay } = req.body ?? {};
    res.status(201).json(await addManualCall({ customerId: customerId || undefined, name, phone, reason, note, dueDay }, req.user?.email ?? undefined));
  } catch (err) {
    send(res, next)(err);
  }
};

// POST /api/dashboard/recalls/manual/:id/outcome { outcome }
export const manualCallOutcome = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await logManualOutcome(String(req.params.id), req.body?.outcome as ManualOutcome, req.body?.note));
  } catch (err) {
    send(res, next)(err);
  }
};

// DELETE /api/dashboard/recalls/manual/:id
export const deleteManualCall = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await removeManualCall(String(req.params.id)));
  } catch (err) {
    send(res, next)(err);
  }
};
