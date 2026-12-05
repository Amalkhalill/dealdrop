'use strict';

const bcrypt = require('bcrypt');

const COST = 10;

// DEMO PASSWORDS (seed data only, for reviewers):
//   admin@dealdrop.test       Admin@12345
//   manager@dealdrop.test     Manager@12345
//   customer01..50@dealdrop.test   Customer@12345
module.exports = {
  async up(queryInterface) {
    const [adminHash, managerHash, customerHash] = await Promise.all([
      bcrypt.hash('Admin@12345', COST),
      bcrypt.hash('Manager@12345', COST),
      bcrypt.hash('Customer@12345', COST),
    ]);
    const now = new Date();
    const base = { is_active: true, created_at: now, updated_at: now };

    const rows = [
      { ...base, name: 'Admin User', email: 'admin@dealdrop.test', password_hash: adminHash, role: 'admin' },
      { ...base, name: 'Deal Manager', email: 'manager@dealdrop.test', password_hash: managerHash, role: 'deal_manager' },
    ];
    for (let i = 1; i <= 50; i += 1) {
      const n = String(i).padStart(2, '0');
      rows.push({ ...base, name: `Customer ${n}`, email: `customer${n}@dealdrop.test`, password_hash: customerHash, role: 'customer' });
    }
    await queryInterface.bulkInsert('users', rows);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query("DELETE FROM users WHERE email LIKE '%@dealdrop.test'");
  },
};