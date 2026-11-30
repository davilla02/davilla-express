'use strict';

const store = require('./store');

// Demo data — every name, phone and parcel below is fictional.
// Business: "Davilla Express — Lomé". Owner login: demo / demo1234.
const DEMO_SHIPMENTS = [
  { sender_name: 'Ama Serwaa', sender_phone: '+228 90 11 22 33', receiver_name: 'Kofi Mensah', receiver_phone: '+228 91 44 55 66', from_zone: 'local', from_city: 'Lomé', to_zone: 'local', to_city: 'Lomé', weight_kg: 2, service: 'express', description: 'Documents envelope', advanceTo: 'Delivered', payment: { amount_xof: 1400, method: 'mobile money', paid: 1 } },
  { sender_name: 'Baba Touré', sender_phone: '+228 92 77 88 99', receiver_name: 'Sena Aho', receiver_phone: '+228 93 10 20 30', from_zone: 'local', from_city: 'Lomé', to_zone: 'national', to_city: 'Kara', weight_kg: 5, service: 'standard', description: 'Box of phone accessories', advanceTo: 'Out for Delivery', payment: { amount_xof: 5000, method: 'cash', paid: 1 } },
  { sender_name: 'Chiamaka Obi', sender_phone: '+228 96 12 34 56', receiver_name: 'Yao Gbegan', receiver_phone: '+228 97 65 43 21', from_zone: 'local', from_city: 'Lomé', to_zone: 'national', to_city: 'Sokodé', weight_kg: 1.5, service: 'express', description: 'Birthday gift, fragile', advanceTo: 'In Transit' },
  { sender_name: 'Fatou Diallo', sender_phone: '+228 90 98 76 54', receiver_name: 'Mariam Sangaré', receiver_phone: '+223 70 11 22 33', from_zone: 'local', from_city: 'Lomé', to_zone: 'regional', to_city: 'Bamako', weight_kg: 8, service: 'standard', description: 'Two bags of cloth (kente)', advanceTo: 'Arrived at Hub' },
  { sender_name: 'Ekua Nyarko', sender_phone: '+228 91 22 33 44', receiver_name: 'Tendai Mukono', receiver_phone: '+228 92 33 44 55', from_zone: 'national', from_city: 'Atakpamé', to_zone: 'local', to_city: 'Lomé', weight_kg: 20, service: 'freight', description: 'Crates of farm produce', advanceTo: 'Picked Up' },
  { sender_name: 'Gustave Ahouansou', sender_phone: '+229 95 11 22 33', receiver_name: 'Ngozi Eze', receiver_phone: '+228 93 44 55 66', from_zone: 'regional', from_city: 'Cotonou', to_zone: 'local', to_city: 'Lomé', weight_kg: 3, service: 'standard', description: 'Spare parts for a motorbike', advanceTo: 'Booked' },
  { sender_name: 'Hawa Bah', sender_phone: '+228 94 55 66 77', receiver_name: 'Lucas Moreau', receiver_phone: '+33 6 12 34 56 78', from_zone: 'local', from_city: 'Lomé', to_zone: 'international', to_city: 'Paris', weight_kg: 4, service: 'express', description: 'Artwork, rolled in a tube', advanceTo: 'In Transit', payment: { amount_xof: 45000, method: 'bank', paid: 0 } },
  { sender_name: 'Ibrahim Cissé', sender_phone: '+228 95 66 77 88', receiver_name: 'Aïcha Koné', receiver_phone: '+225 07 11 22 33 44', from_zone: 'local', from_city: 'Lomé', to_zone: 'regional', to_city: 'Abidjan', weight_kg: 12, service: 'freight', description: 'Sacks of shea butter', advanceTo: 'Exception' },
];

const { PIPELINE } = require('./rates');

function seed(db) {
  db.exec('DELETE FROM payments; DELETE FROM status_events; DELETE FROM shipments; DELETE FROM sessions; DELETE FROM users;');
  store.createUser(db, 'demo', 'demo1234');
  const made = [];
  for (const d of DEMO_SHIPMENTS) {
    const { advanceTo, payment, ...data } = d;
    const s = store.createShipment(db, data);
    if (advanceTo && advanceTo !== 'Booked') {
      if (advanceTo === 'Exception') {
        store.advanceStatus(db, s.id, 'Exception');
      } else {
        const target = PIPELINE.indexOf(advanceTo);
        for (let i = 1; i <= target; i++) store.advanceStatus(db, s.id, PIPELINE[i]);
      }
    }
    if (payment) store.addPayment(db, s.id, payment);
    made.push(store.getShipment(db, s.id));
  }
  return made;
}

module.exports = { seed, DEMO_SHIPMENTS };
