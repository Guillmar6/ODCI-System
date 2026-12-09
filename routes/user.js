const express = require('express');

const router = express.Router();

router.get('/', async function(req, res, next) {
    const {
        view
    } = req.query;
    res.render('user/mainBody', {
        currentNav: view,
        profileName: req.user.name,
        notificationUserId: req.user.id,
        role: req.user.role
    });
});

module.exports = router;