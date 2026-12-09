const express = require('express');

const router = express.Router();

router.get('/', async function(req, res, next) {
    const {
        view
    } = req.query;
    if (view === 'department-schedules' && req.user.role !== 'chairPerson') {
        return res.status(403).render('error', {
            message: 'You are not authorized to access this page.',
            error: { status: 403, stack: '' }
        });
    }

    res.render('user/mainBody', {
        currentNav: view,
        profileName: req.user.name,
        notificationUserId: req.user.id,
        role: req.user.role
    });
});

module.exports = router;