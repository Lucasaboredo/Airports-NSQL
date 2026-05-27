const express = require('express');
const mongoose = require('mongoose');
const { createClient } = require('redis');
const cors = require('cors');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json());

// MongoDB Airport Schema
const airportSchema = new mongoose.Schema({
    name: String,
    city: String,
    iata_faa: String,
    icao: String,
    lat: Number,
    lng: Number,
    alt: Number,
    tz: String
});
const Airport = mongoose.model('Airport', airportSchema);

// Redis Clients
const redisGeo = createClient({ url: process.env.REDIS_GEO_URL || 'redis://redis-geo:6379' });
const redisPop = createClient({ url: process.env.REDIS_POP_URL || 'redis://redis-pop:6379' });

redisGeo.on('error', (err) => console.log('Redis GEO Client Error', err));
redisPop.on('error', (err) => console.log('Redis POP Client Error', err));

async function connectDatabases() {
    await mongoose.connect(process.env.MONGO_URL || 'mongodb://mongo:27017/airport_db');
    console.log('Connected to MongoDB');
    
    await redisGeo.connect();
    console.log('Connected to Redis GEO');
    
    await redisPop.connect();
    console.log('Connected to Redis POP');
    
    await seedData();
}

async function seedData() {
    const count = await Airport.countDocuments();
    if (count === 0) {
        console.log('No airports found in DB. Starting automatic seed...');
        try {
            if (!fs.existsSync('/data/data_trasport.json')) {
                console.log('Data file not found at /data/data_trasport.json');
                return;
            }
            const fileContent = fs.readFileSync('/data/data_trasport.json', 'utf8');
            // Fix formatting of consecutive JSON objects to a valid JSON array
            const fixedContent = '[' + fileContent.replace(/}\s*\{/g, '},{') + ']';
            const airports = JSON.parse(fixedContent);
            
            for (const apt of airports) {
                // Ignore missing iata code or coordinates if any
                if (!apt.iata_faa || !apt.lat || !apt.lng) continue;
                
                // Save to MongoDB
                const newAirport = new Airport(apt);
                await newAirport.save();
                
                // Save to Redis GEO
                await redisGeo.geoAdd('airports-geo', {
                    longitude: apt.lng,
                    latitude: apt.lat,
                    member: apt.iata_faa
                });
            }
            console.log(`Seeded ${airports.length} airports into MongoDB and Redis GEO.`);
        } catch (error) {
            console.error('Error during data seeding:', error);
        }
    } else {
        console.log(`Database already seeded with ${count} airports.`);
    }
}

connectDatabases().catch(console.error);

// Routes
// 1. POST /airports
app.post('/airports', async (req, res) => {
    try {
        const apt = req.body;
        const newAirport = new Airport(apt);
        await newAirport.save();
        
        if (apt.iata_faa && apt.lat && apt.lng) {
            await redisGeo.geoAdd('airports-geo', {
                longitude: apt.lng,
                latitude: apt.lat,
                member: apt.iata_faa
            });
        }
        res.status(201).json(newAirport);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. GET /airports
app.get('/airports', async (req, res) => {
    try {
        const airports = await Airport.find();
        res.json(airports);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 3. GET /airports/nearby?lat=..&lng=..&radius=km
app.get('/airports/nearby', async (req, res) => {
    try {
        const lat = parseFloat(req.query.lat);
        const lng = parseFloat(req.query.lng);
        const radius = parseFloat(req.query.radius); // in km
        
        if (!lat || !lng || !radius) {
            return res.status(400).json({ error: 'lat, lng, and radius (km) are required' });
        }
        
        // georadius airports-geo lng lat radius km
        const results = await redisGeo.geoRadius('airports-geo', { latitude: lat, longitude: lng }, radius, 'km');
        
        // results is an array of iata codes (strings) if no WITH* options are used in redis v4 driver
        // get full airport details from Mongo
        const airports = await Airport.find({ iata_faa: { $in: results } });
        res.json(airports);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 4. GET /airports/popular
app.get('/airports/popular', async (req, res) => {
    try {
        // ZREVRANGE airport_popularity 0 9 WITHSCORES
        const results = await redisPop.zRangeWithScores('airport_popularity', 0, 9, { REV: true });
        // Fetch details from Mongo
        const iatas = results.map(r => r.value);
        const airports = await Airport.find({ iata_faa: { $in: iatas } });
        
        // Merge with scores
        const responseData = results.map(r => {
            const apt = airports.find(a => a.iata_faa === r.value);
            return {
                airport: apt || { iata_faa: r.value },
                visits: r.score
            };
        });
        res.json(responseData);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 5. GET /airports/:iata_code
app.get('/airports/:iata_code', async (req, res) => {
    try {
        const iata = req.params.iata_code;
        const airport = await Airport.findOne({ iata_faa: iata });
        if (!airport) return res.status(404).json({ error: 'Airport not found' });
        
        // Increment popularity
        await redisPop.zIncrBy('airport_popularity', 1, iata);
        // Ensure TTL of 1 day (86400 seconds)
        // Note: this will reset the TTL to 1 day every time it's accessed, as requested by standard behavior
        await redisPop.expire('airport_popularity', 86400);
        
        res.json(airport);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 6. PUT /airports/:iata_code
app.put('/airports/:iata_code', async (req, res) => {
    try {
        const iata = req.params.iata_code;
        const updated = await Airport.findOneAndUpdate({ iata_faa: iata }, req.body, { new: true });
        if (!updated) return res.status(404).json({ error: 'Airport not found' });
        
        // Update redis geo if coordinates changed
        if (req.body.lat && req.body.lng) {
            await redisGeo.geoAdd('airports-geo', {
                longitude: req.body.lng,
                latitude: req.body.lat,
                member: iata
            });
        }
        res.json(updated);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 7. DELETE /airports/:iata_code
app.delete('/airports/:iata_code', async (req, res) => {
    try {
        const iata = req.params.iata_code;
        const deleted = await Airport.findOneAndDelete({ iata_faa: iata });
        if (!deleted) return res.status(404).json({ error: 'Airport not found' });
        
        // Delete from Redis
        await redisGeo.zRem('airports-geo', iata);
        await redisPop.zRem('airport_popularity', iata);
        
        res.json({ message: 'Airport deleted' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Backend API running on port ${PORT}`);
});
