'use strict';

// Fictional city data for the demo. Nothing here refers to a real place or person.
module.exports = {
  DEPARTMENTS: ['Public Works', 'Parks & Recreation', 'Code Enforcement', 'Utilities', 'Administration'],

  // [name, department, target response time in hours (null for none)]
  CATEGORIES: [
    ['Pothole', 'Public Works', 72],
    ['Street light outage', 'Public Works', 48],
    ['Broken sidewalk', 'Public Works', 168],
    ['Park maintenance', 'Parks & Recreation', 120],
    ['Graffiti', 'Code Enforcement', 168],
    ['Illegal dumping', 'Code Enforcement', 72],
    ['Water leak', 'Utilities', 24],
    ['General question', 'Administration', null],
  ],

  USERS: [
    { key: 'admin', name: 'Admin Demo', email: 'admin@demo.city', password: 'Admin123!', role: 'admin', department: 'Administration' },
    { key: 'staff', name: 'Sam Staff', email: 'staff@demo.city', password: 'Staff123!', role: 'staff', department: 'Public Works' },
    { key: 'citizen', name: 'Casey Citizen', email: 'citizen@demo.city', password: 'Citizen123!', role: 'citizen' },
    { key: 'riley', name: 'Riley Resident', email: 'riley@demo.city', password: 'Citizen123!', role: 'citizen' },
    { key: 'morgan', name: 'Morgan Neighbor', email: 'morgan@demo.city', password: 'Citizen123!', role: 'citizen' },
  ],

  // [title, category, status, priority, daysAgo, submitterKey, assigneeKey, location]
  SAMPLE_TICKETS: [
    ['Large pothole in the bike lane', 'Pothole', 'in_progress', 'high', 12, 'riley', 'staff', '5th Ave & Oak St'],
    ['Street light out on Harbor Road', 'Street light outage', 'closed', 'medium', 20, 'riley', 'staff', 'Harbor Rd near #140'],
    ['Cracked sidewalk outside the library', 'Broken sidewalk', 'new', 'low', 1, 'morgan', null, 'Library, Main St'],
    ['Swing set bolt is loose', 'Park maintenance', 'waiting_citizen', 'medium', 6, 'riley', 'staff', 'Riverside Park playground'],
    ['Graffiti on the underpass wall', 'Graffiti', 'open', 'low', 9, 'morgan', 'staff', 'Ridge Underpass'],
    ['Couch dumped behind the plaza', 'Illegal dumping', 'new', 'medium', 2, 'citizen', null, 'Palm Plaza rear lot'],
    ['Water pooling at the intersection after rain', 'Water leak', 'in_progress', 'high', 4, 'citizen', 'staff', 'Pine St & 3rd'],
    ['Pothole on Ocean Blvd near the school', 'Pothole', 'closed', 'critical', 30, 'morgan', 'staff', 'Ocean Blvd at Lincoln Elementary'],
    ['Question about yard waste pickup days', 'General question', 'closed', 'low', 15, 'riley', null, null],
    ['Tree branch blocking the sidewalk', 'Park maintenance', 'open', 'medium', 3, 'citizen', null, 'Elm Park entrance'],
    ['Street light flickering all night', 'Street light outage', 'open', 'medium', 5, 'riley', 'staff', 'Oak St #22'],
    ['Pothole report (duplicate of an existing work order)', 'Pothole', 'rejected', 'low', 25, 'citizen', null, 'Main St'],
    ['Fire hydrant leaking water', 'Water leak', 'new', 'high', 0, 'morgan', null, 'Maple Ave & 2nd St'],
    ['Broken bench in the central park', 'Park maintenance', 'closed', 'low', 18, 'citizen', 'staff', 'Central Park'],
    ['Tires dumped on the river trail', 'Illegal dumping', 'in_progress', 'medium', 7, 'riley', 'staff', 'River Trail, mile 2'],
    ['Missing ramp at the crosswalk', 'Broken sidewalk', 'open', 'high', 10, 'morgan', 'staff', 'Harbor & Pine crosswalk'],
  ],
};
