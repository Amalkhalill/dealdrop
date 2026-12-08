'use strict';

const { z } = require('zod');

// from / to: "2026-12-01" (= midnight UTC) or a full ISO time with an offset ("2026-12-01T00:00:00+05:00").
// The range is [from, to): `from` is included, `to` is NOT. The web UI sends exact instants for the
// user's local days, so the API never has to guess a time zone.
const instant = z.string().trim().transform((value, ctx) => {
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const isInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value);
  const date = isDay || isInstant ? new Date(isDay ? `${value}T00:00:00.000Z` : value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Use a date (2026-12-01) or an ISO time with an offset (2026-12-01T00:00:00+05:00)' });
    return z.NEVER;
  }
  return date.toISOString();
});

const range = {
  from: instant.optional(),
  to: instant.optional(),
};

const fromBeforeTo = (value) => !value.from || !value.to || new Date(value.from) < new Date(value.to);
const orderMessage = { message: 'from must be before to', path: ['to'] };

const dealAnalyticsQuery = z.object(range).refine(fromBeforeTo, orderMessage);

const analyticsListQuery = z.object({
  ...range,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
}).refine(fromBeforeTo, orderMessage);

module.exports = { dealAnalyticsQuery, analyticsListQuery };
