import express from 'express';
import request from 'supertest';
import { generalApiRateLimit } from './rateLimit.middleware';

const app = express();
app.use('/api/v1', generalApiRateLimit, (_req, res) => void res.json({}));

describe('generalApiRateLimit', () => {
  it('gives reads of the website content their own, higher limit', async () => {
    const website = await request(app).get('/api/v1/public/websites/city-calls/location-pages');
    const other = await request(app).get('/api/v1/bookings');
    const booking = await request(app).post('/api/v1/public/websites/city-calls/quick-bookings');
    expect(website.headers).toMatchObject({ 'ratelimit-limit': '3000', 'ratelimit-remaining': '2999' });
    expect(other.headers).toMatchObject({ 'ratelimit-limit': '300', 'ratelimit-remaining': '299' });
    expect(booking.headers).toMatchObject({ 'ratelimit-limit': '300', 'ratelimit-remaining': '298' });
  });
});
