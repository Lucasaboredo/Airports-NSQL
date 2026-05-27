const API_URL = 'http://localhost:3000';

// Initialize map
const map = L.map('map').setView([20, 0], 2);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="http://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(map);

const markers = L.markerClusterGroup();

// Load airports
async function loadAirports() {
    try {
        const response = await fetch(`${API_URL}/airports`);
        const airports = await response.json();
        
        airports.forEach(apt => {
            if (apt.lat && apt.lng) {
                const marker = L.marker([apt.lat, apt.lng]);
                marker.bindPopup(`<b>${apt.name}</b><br>${apt.iata_faa}`);
                
                // Add click event
                marker.on('click', () => fetchAirportDetails(apt.iata_faa));
                
                markers.addLayer(marker);
            }
        });
        
        map.addLayer(markers);
    } catch (error) {
        console.error('Error loading airports:', error);
    }
}

// Fetch details
async function fetchAirportDetails(iata) {
    try {
        const response = await fetch(`${API_URL}/airports/${iata}`);
        const data = await response.json();
        
        const detailsContent = document.getElementById('details-content');
        if (data.error) {
            detailsContent.innerHTML = `<p style="color:red">Error: ${data.error}</p>`;
            return;
        }
        
        detailsContent.innerHTML = `
            <p><strong>Name:</strong> ${data.name}</p>
            <p><strong>City:</strong> ${data.city}</p>
            <p><strong>IATA/FAA:</strong> ${data.iata_faa}</p>
            <p><strong>ICAO:</strong> ${data.icao || 'N/A'}</p>
            <p><strong>Altitude:</strong> ${data.alt} ft</p>
            <p><strong>Timezone:</strong> ${data.tz}</p>
            <p><strong>Coords:</strong> ${data.lat}, ${data.lng}</p>
        `;
    } catch (error) {
        console.error('Error fetching details:', error);
    }
}

// Popular airports
document.getElementById('btn-popular').addEventListener('click', async () => {
    try {
        const popularList = document.getElementById('popular-list');
        const popularUl = document.getElementById('popular-ul');
        popularList.style.display = 'block';
        popularUl.innerHTML = '<li>Loading...</li>';
        
        const response = await fetch(`${API_URL}/airports/popular`);
        const data = await response.json();
        
        popularUl.innerHTML = '';
        if (data.length === 0) {
            popularUl.innerHTML = '<li>No data yet</li>';
            return;
        }
        
        data.forEach(item => {
            const li = document.createElement('li');
            const name = item.airport.name || item.airport.iata_faa;
            li.innerHTML = `<span>${name} (${item.airport.iata_faa})</span> <span class="visits">${item.visits}</span>`;
            popularUl.appendChild(li);
        });
    } catch (error) {
        console.error('Error fetching popular airports:', error);
    }
});

// Init
loadAirports();
