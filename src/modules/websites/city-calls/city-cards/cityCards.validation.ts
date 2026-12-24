import { z } from 'zod';
import { imagePathSchema } from '../blogs/blogs.validation';

export const CITY_CARDS_MAX = 24;

const citySchema = z
  .object({
    name: z.string().trim().min(2, 'City name is required').max(60),
    // Empty: the website draws a skyline.
    image: imagePathSchema,
    imageAlt: z.string().trim().max(200),
    // Off hides the city's card; its pages stay live.
    active: z.boolean(),
  })
  .strict();

export const cityCardsSchema = z
  .object({
    // Follows the service's name: "AC Service" + "in your city".
    headingText: z.string().trim().min(1, 'Heading is required').max(80),
    description: z.string().trim().max(200),
    // In the order the cards are shown.
    cities: z
      .array(citySchema)
      .max(CITY_CARDS_MAX)
      .refine((cities) => new Set(cities.map((c) => c.name.toLowerCase())).size === cities.length, 'Each city can be added only once'),
  })
  .strict();

export const createCityPagesSchema = z.object({ city: z.string().trim().min(2).max(60) }).strict();

export type CityCardsContent = z.infer<typeof cityCardsSchema>;
