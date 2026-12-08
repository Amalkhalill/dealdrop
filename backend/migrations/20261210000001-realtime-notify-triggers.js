'use strict';

// Batch 16 (SHOULD: real-time updates over SSE).
//
// PostgreSQL itself announces changes with NOTIFY, from triggers. Every API instance LISTENs
// (see src/realtime/pgListener.js) and forwards the announcement to its own browsers. So:
//   * a change made by ANY process (API, worker, a script) reaches ALL API instances;
//   * NOTIFY is delivered only when the transaction COMMITS: a rolled-back change announces nothing;
//   * nothing about "who is connected" is stored in the database, and Redis is not involved.
//
// Two channels:
//   dd_deal : public. A deal's stock / status / times changed. Drafts are never announced.
//   dd_user : private. Something changed that concerns ONE customer (their reservation, their
//             waitlist place, a new notification). The hub delivers it only to that user.
// Payloads are tiny (ids and a few fields): a notification is a hint, the browser refetches details
// through the normal, permission-checked API.

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE FUNCTION dd_notify_deal() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        -- Drafts are invisible to customers: a draft that stays a draft announces nothing.
        IF NEW.status = 'DRAFT' AND (TG_OP = 'INSERT' OR OLD.status = 'DRAFT') THEN
          RETURN NULL;
        END IF;
        IF NEW.status = 'DRAFT' THEN
          -- A deal went back to draft (unscheduled): only say "it is gone", reveal nothing else.
          PERFORM pg_notify('dd_deal', json_build_object('id', NEW.id, 'status', NEW.status)::text);
        ELSE
          PERFORM pg_notify('dd_deal', json_build_object(
            'id', NEW.id, 'status', NEW.status,
            'available_stock', NEW.available_stock, 'held_stock', NEW.held_stock,
            'sold_stock', NEW.sold_stock, 'total_stock', NEW.total_stock,
            'go_live_at', NEW.go_live_at, 'ends_at', NEW.ends_at)::text);
        END IF;
        RETURN NULL;
      END
      $fn$;

      CREATE TRIGGER dd_deal_notify_insert AFTER INSERT ON deals
        FOR EACH ROW EXECUTE FUNCTION dd_notify_deal();
      CREATE TRIGGER dd_deal_notify_update AFTER UPDATE ON deals
        FOR EACH ROW
        WHEN (OLD.status IS DISTINCT FROM NEW.status
           OR OLD.available_stock IS DISTINCT FROM NEW.available_stock
           OR OLD.held_stock IS DISTINCT FROM NEW.held_stock
           OR OLD.sold_stock IS DISTINCT FROM NEW.sold_stock
           OR OLD.total_stock IS DISTINCT FROM NEW.total_stock
           OR OLD.go_live_at IS DISTINCT FROM NEW.go_live_at
           OR OLD.ends_at IS DISTINCT FROM NEW.ends_at)
        EXECUTE FUNCTION dd_notify_deal();

      CREATE FUNCTION dd_notify_reservation() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        PERFORM pg_notify('dd_user', json_build_object(
          'user_id', NEW.user_id, 'type', 'reservation',
          'id', NEW.id, 'deal_id', NEW.deal_id, 'status', NEW.status)::text);
        RETURN NULL;
      END
      $fn$;
      CREATE TRIGGER dd_reservation_notify_insert AFTER INSERT ON reservations
        FOR EACH ROW EXECUTE FUNCTION dd_notify_reservation();
      CREATE TRIGGER dd_reservation_notify_update AFTER UPDATE ON reservations
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION dd_notify_reservation();

      CREATE FUNCTION dd_notify_waitlist() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        PERFORM pg_notify('dd_user', json_build_object(
          'user_id', NEW.user_id, 'type', 'waitlist',
          'id', NEW.id, 'deal_id', NEW.deal_id, 'status', NEW.status)::text);
        RETURN NULL;
      END
      $fn$;
      CREATE TRIGGER dd_waitlist_notify_insert AFTER INSERT ON waitlist_entries
        FOR EACH ROW EXECUTE FUNCTION dd_notify_waitlist();
      CREATE TRIGGER dd_waitlist_notify_update AFTER UPDATE ON waitlist_entries
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
        EXECUTE FUNCTION dd_notify_waitlist();

      CREATE FUNCTION dd_notify_notification() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        PERFORM pg_notify('dd_user', json_build_object(
          'user_id', NEW.user_id, 'type', 'notification',
          'id', NEW.id, 'kind', NEW.kind, 'deal_id', NEW.deal_id)::text);
        RETURN NULL;
      END
      $fn$;
      CREATE TRIGGER dd_notification_notify_insert AFTER INSERT ON notifications
        FOR EACH ROW EXECUTE FUNCTION dd_notify_notification();
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TRIGGER IF EXISTS dd_notification_notify_insert ON notifications;
      DROP TRIGGER IF EXISTS dd_waitlist_notify_update ON waitlist_entries;
      DROP TRIGGER IF EXISTS dd_waitlist_notify_insert ON waitlist_entries;
      DROP TRIGGER IF EXISTS dd_reservation_notify_update ON reservations;
      DROP TRIGGER IF EXISTS dd_reservation_notify_insert ON reservations;
      DROP TRIGGER IF EXISTS dd_deal_notify_update ON deals;
      DROP TRIGGER IF EXISTS dd_deal_notify_insert ON deals;
      DROP FUNCTION IF EXISTS dd_notify_notification();
      DROP FUNCTION IF EXISTS dd_notify_waitlist();
      DROP FUNCTION IF EXISTS dd_notify_reservation();
      DROP FUNCTION IF EXISTS dd_notify_deal();
    `);
  },
};
