import { Router } from 'express';
import settingsRoutes from './routes/settingsRoutes';
import dataSourceRoutes from './routes/dataSourceRoutes';

const router = Router();
router.use('/settings', settingsRoutes);

export default router;
export const dataSourceRouter = dataSourceRoutes;
