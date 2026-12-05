'use strict';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Three demo deals: one SCHEDULED, one LIVE, one SOLD_OUT.
// The SOLD_OUT deal gets a complete, consistent history (reservations, payments,
// events and ledger rows) so the reconciliation report balances from day one.
module.exports = {
  async up(queryInterface, Sequelize) {
    const { QueryTypes } = Sequelize;
    const db = queryInterface.sequelize;

    // One transaction: either everything is seeded or nothing is.
    await db.transaction(async (transaction) => {
      const now = Date.now();
      const select = (sql, replacements) => db.query(sql, { type: QueryTypes.SELECT, replacements, transaction });

      const [manager] = await select("SELECT id FROM users WHERE email = 'manager@dealdrop.test'");
      const buyers = await select("SELECT id FROM users WHERE role = 'customer' ORDER BY id LIMIT 5");
      if (!manager || buyers.length < 5) throw new Error('Run the users seeder first');

      const common = {
        created_by: manager.id,
        per_customer_limit: 2,
        hold_minutes: 10,
        held_stock: 0,
        created_at: new Date(now),
        updated_at: new Date(now),
      };

      await queryInterface.bulkInsert('deals', [
        {
          ...common,
          title: 'Noise-Cancelling Headphones - 60% off',
          description: 'Wireless over-ear headphones with 30-hour battery. Goes live tomorrow.',
          image_url: 'https://picsum.photos/seed/dealdrop-headphones/800/500',
          original_price: 200.0, deal_price: 80.0,
          starting_stock: 50, total_stock: 50, available_stock: 50, sold_stock: 0,
          go_live_at: new Date(now + DAY), ends_at: new Date(now + 2 * DAY), status: 'SCHEDULED',
        },
        {
          ...common,
          title: 'Smart Fitness Watch - 40% off',
          description: 'GPS fitness watch with heart-rate tracking. Live right now.',
          image_url: 'https://picsum.photos/seed/dealdrop-watch/800/500',
          original_price: 150.0, deal_price: 90.0,
          starting_stock: 50, total_stock: 50, available_stock: 50, sold_stock: 0,
          go_live_at: new Date(now - HOUR), ends_at: new Date(now + 7 * DAY), status: 'LIVE',
        },
        {
          ...common,
          title: 'Limited Edition Sneakers - 50% off',
          description: 'Numbered collector sneakers. Every pair has already been sold.',
          image_url: 'https://picsum.photos/seed/dealdrop-sneakers/800/500',
          original_price: 120.0, deal_price: 60.0,
          starting_stock: 10, total_stock: 10, available_stock: 0, sold_stock: 10,
          go_live_at: new Date(now - 2 * HOUR), ends_at: new Date(now + 7 * DAY), status: 'SOLD_OUT',
        },
      ], { transaction });

      const [soldOut] = await select("SELECT id, go_live_at FROM deals WHERE title = 'Limited Edition Sneakers - 50% off'");
      const goLive = new Date(soldOut.go_live_at).getTime();

      // 5 customers x 2 units = 10 units, all CONFIRMED.
      await queryInterface.bulkInsert('reservations', buyers.map((buyer, i) => ({
        deal_id: soldOut.id,
        user_id: buyer.id,
        quantity: 2,
        status: 'CONFIRMED',
        expires_at: new Date(goLive + (i + 1) * MINUTE + 10 * MINUTE),
        created_at: new Date(goLive + (i + 1) * MINUTE),
      })), { transaction });

      const reservations = await select('SELECT id, user_id, created_at FROM reservations WHERE deal_id = :dealId ORDER BY id', { dealId: soldOut.id });

      const events = [];
      const payments = [];
      const ledger = [];
      reservations.forEach((r) => {
        const t0 = new Date(r.created_at).getTime();
        events.push(
          { reservation_id: r.id, from_status: null, to_status: 'ACTIVE_HOLD', reason: 'Reservation created', at: new Date(t0) },
          { reservation_id: r.id, from_status: 'ACTIVE_HOLD', to_status: 'PAYMENT_PENDING', reason: 'Payment started', at: new Date(t0 + 30000) },
          { reservation_id: r.id, from_status: 'PAYMENT_PENDING', to_status: 'CONFIRMED', reason: 'Payment approved', at: new Date(t0 + 31000) },
        );
        payments.push({
          reservation_id: r.id, charge_key: `${r.id}:seed-${r.id}`, amount: 120.0, card_last4: '4242',
          status: 'APPROVED', failure_reason: null, poll_attempts: 0,
          created_at: new Date(t0 + 30000), resolved_at: new Date(t0 + 31000),
        });
        ledger.push(
          {
            deal_id: soldOut.id, reservation_id: r.id, entry_type: 'reserve',
            delta_available: -2, delta_held: 2, delta_sold: 0,
            actor_id: r.user_id, actor_type: 'user', reason: 'Customer reserved 2 units', created_at: new Date(t0),
          },
          {
            deal_id: soldOut.id, reservation_id: r.id, entry_type: 'confirm',
            delta_available: 0, delta_held: -2, delta_sold: 2,
            actor_id: null, actor_type: 'system', reason: 'Payment approved', created_at: new Date(t0 + 31000),
          },
        );
      });

      await queryInterface.bulkInsert('reservation_events', events, { transaction });
      await queryInterface.bulkInsert('payments', payments, { transaction });
      await queryInterface.bulkInsert('ledger_entries', ledger, { transaction });
    });
  },

  // DEV ONLY. The ledger is append-only, so rows cannot be DELETEd; TRUNCATE is the only way to
  // wipe it. This removes ALL deal data (including deals you created yourself).
  async down(queryInterface) {
    await queryInterface.sequelize.query(
      'TRUNCATE TABLE ledger_entries, reservation_events, payments, reservations, deals RESTART IDENTITY CASCADE',
    );
  },
};