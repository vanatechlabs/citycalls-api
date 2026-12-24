import { CityCardsContent } from './cityCards.validation';

// Shown until Admin → Blog Section → City Cards is first saved. The photos are
// bundled with the website (public/assets/Cities).
export const cityCardsDefault = (): CityCardsContent => ({
  headingText: 'in your city',
  description: 'Choose your city to see local service details and book a visit.',
  cities: [
    { name: 'Ghaziabad', image: '/assets/Cities/ghaziabad-wide.webp', imageAlt: 'Apartment towers in Indirapuram, Ghaziabad', active: true },
    { name: 'Noida', image: '/assets/Cities/noida-wide.webp', imageAlt: 'Noida–Greater Noida Expressway at night', active: true },
    { name: 'Delhi NCR', image: '/assets/Cities/delhi-wide.webp', imageAlt: 'India Gate, New Delhi, at sunset', active: true },
    { name: 'Gurugram', image: '/assets/Cities/gurugram-wide.webp', imageAlt: 'DLF Cyber City, Gurugram', active: true },
    { name: 'Faridabad', image: '/assets/Cities/faridabad-wide.webp', imageAlt: 'Delhi–Faridabad Skyway', active: true },
  ],
});
