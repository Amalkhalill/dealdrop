'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { authorize } = require('../policies');
const schemas = require('../validation/schemas');
const controller = require('../controllers/dealController');

const router = express.Router();
const idParams = validate({ params: schemas.dealIdParam });

// Every deal endpoint needs a logged-in user. The fine-grained rules (role, ownership, state)
// are applied by the policy layer inside the service, on the locked deal row.
router.use('/deals', authenticate);

router.get('/deals', validate({ query: schemas.listDeals }), controller.list);
router.post('/deals', authorize('deals:create'), validate({ body: schemas.createDeal }), controller.create);
router.get('/deals/:id', idParams, controller.get);
router.patch('/deals/:id', validate({ params: schemas.dealIdParam, body: schemas.updateDeal }), controller.update);
router.post('/deals/:id/schedule', idParams, controller.schedule);
router.post('/deals/:id/unschedule', idParams, controller.unschedule);
router.post('/deals/:id/end', idParams, controller.end);

module.exports = router;