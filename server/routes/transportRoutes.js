import express from 'express';
import { 
  getClientTransportData, 
  getBoeExtract, 
  getTrackingStatusHistory,
  searchTruckTracking,
  getTruckVahanDetails,
  getVehicleGpsHistory,
  streamVehicleGpsJourney
} from '../controllers/transportController.js';
import { authenticateUser } from '../middlewares/authMiddleware.js';

const router = express.Router();

// Allow EventSource token query param for SSE stream before auth middleware
router.use((req, res, next) => {
  if (!req.headers.authorization && req.query?.token && req.path === '/gps/stream') {
    req.headers.authorization = req.query.token.startsWith('Bearer ')
      ? req.query.token
      : `Bearer ${req.query.token}`;
  }
  next();
});

// Protect all routes
router.use(authenticateUser);

// Proxy route for transport data
router.get('/data', getClientTransportData);
router.get('/boe-extract', getBoeExtract);
router.get('/tracking-history', getTrackingStatusHistory);
router.post('/truck-tracking/search', searchTruckTracking);
router.get('/truck-tracking/vahan-details/:vehicleNo', getTruckVahanDetails);
router.get('/gps/history', getVehicleGpsHistory);
router.get('/gps/stream', streamVehicleGpsJourney);

export default router;

