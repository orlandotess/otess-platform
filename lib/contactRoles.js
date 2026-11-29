// Roles que un contacto del cliente puede tener para OTESS.
// Deben coincidir con el CHECK de client_contacts.roles
// (migrations/2026-11-29-contact-roles.sql). Las etiquetas viven en
// messages/*.json bajo shared.contactRoles.<key>.
export const CONTACT_ROLES = [
  { key: 'decisor', icon: '💼' },
  { key: 'facturacion', icon: '💰' },
  { key: 'tecnico', icon: '🖥️' },
  { key: 'acceso', icon: '🔑' },
  { key: 'emergencias', icon: '🚨' },
];

export const CONTACT_ROLE_ICON = Object.fromEntries(CONTACT_ROLES.map(r => [r.key, r.icon]));

export function hasRole(contact, role) {
  return Array.isArray(contact?.roles) && contact.roles.includes(role);
}

// Emails de los contactos con alguno de los roles dados — para pre-marcar CC.
export function emailsForRoles(contacts = [], roles = []) {
  return [...new Set(
    contacts.filter(c => c.email && roles.some(r => hasRole(c, r))).map(c => c.email)
  )];
}

// Pone primero a los contactos con alguno de los roles dados (orden estable).
export function sortByRoles(contacts = [], roles = []) {
  const score = c => (roles.some(r => hasRole(c, r)) ? 0 : 1);
  return [...contacts].sort((a, b) => score(a) - score(b));
}

// Texto corto "Cargo · 💰 🖥️" para etiquetas de selects y listas.
export function contactRoleSuffix(contact) {
  const icons = (contact?.roles ?? []).map(r => CONTACT_ROLE_ICON[r]).filter(Boolean).join(' ');
  return [contact?.job_title, icons].filter(Boolean).join(' · ');
}
