// Choices offered on the Google order form ("Food Bank Order Form 2026"), by response
// column (0-based index in the responses tab). `label` is the exact option text read
// from the live form on December 9, 2026; responses store these labels joined by ", ".
// `name` is what sheets and the tablet show. If the form's wording changes, a choice
// still matches on its English part (`english`, default: text before the first "/");
// anything else prints verbatim with a "(check)" flag. Row 2's "Other" write-in also
// prints verbatim with that flag.
export const formChoicesVerified = true;

export type Stage = "dry" | "fresh" | "frozen";
export type Choice = { name: string; label: string; english?: string };
export type ChoiceColumn = {
  index: number;
  stage: Stage;
  heading: string;
  options: Choice[];
};

const c = (name: string, label: string, english?: string): Choice =>
  english ? { name, label, english } : { name, label };

export const babyColumn: ChoiceColumn = {
  index: 19,
  stage: "dry",
  heading: "Row 2: baby",
  options: [c("Diapers", "Diapers/ Pañales"), c("Formula", "Formula /Forma")],
};

export const choiceColumns: ChoiceColumn[] = [
  babyColumn,
  {
    index: 23,
    stage: "dry",
    heading: "Row 2: pantry",
    options: [
      c("Pasta and Sauce", "Pasta and Sauce/ Pasta y salsa"),
      c("Mac n Cheese", "Mac n Cheese/Macarrones co queso"),
      c("Rice", "Rice/arroz"),
      c("Skillet Meals", "Skillet Meals/comidas en sarten"),
      c("Canned Chicken", "Chicken/Canned/pollo enlatado", "Chicken/Canned"),
      c("Tuna", "Tuna/atun"),
      c("Canned Fish (other kinds)", "Canned other kinds of fish/Enlatado otro fis"),
      c("Pork n Beans", "Pork n Beans"),
      c("Mashed Potatoes", "Mashed Potatoes/pure de papas"),
      c("Ramen", "Ramen"),
      c("Canned Goods", "Canned Goods/productos enlatados"),
      c("Applesauce", "Applesauce/coba"),
      c("Pinto Beans", "Pinto Beans/frijoles pintos"),
      c("Garbanzo Beans", "Garbonzo Beans/", "Garbonzo Beans"),
      c("Refried Beans", "Refried Beans/ Frijoles refritos"),
      c("Black Beans", "Black Beans/ Frijoles Negros"),
      c("Laundry Soap", "Laundry Soap/jabon para lavar ropa"),
      c("Dishwasher Detergent", "Dishwasher detergent/Detergente para lavavajillas"),
      c("Multi-Purpose Cleaner", "Multi purpose cleaner/limpiador multiusos"),
      c("Body Wash", "Body Wash/gell de bano"),
      c("Shampoo", "Shampoo/champu"),
    ],
  },
  {
    index: 24,
    stage: "dry",
    heading: "Row 3: snacks & pets",
    options: [
      c("Dry Cat Food", "Cat Food Dry/comida de gato seca"),
      c("Wet Cat Food", "Wet Cat Food/comida humeda para gatos"),
      c("Cat Treats", "Treats for your Cat/golosinas de gatos"),
      c("Kitty Litter", "Kitty Litter/para gatos"),
      c("Wet Dog Food", "Dog Food Wet/comida de perro mojada"),
      c("Dry Dog Food", "Dog Food Dry/comida de perro seca"),
      c("Dog Treats", "Treats for your Dog/golosinas de perros"),
      c("Snacks", "Snacks/aperit"),
      c("Candy", "Candy/dulce"),
    ],
  },
  {
    // The form gives this question no title; the sheet calls the column "Column 25".
    index: 25,
    stage: "dry",
    heading: "Pantry: baking & breakfast",
    options: [
      c("Baking", "Baking/ Horneado"),
      c("Broth", "Broth/caldo"),
      c("Spices", "Spices/ Especias"),
      c("Peanut Butter", "Peanut Butter / mantequilla de maní cremosa"),
      c("Jelly", "Jelly/gelatina"),
      c("Condiments", "Condiments/condimentos"),
      c("Pudding", "Pudding/pudin"),
      c("Hot Chocolate", "Hot Chocolate/chocolate calienre"),
      c("Whole Bean Coffee", "Whole Beans Coffee/cafe en grano"),
      c("Ground Coffee", "Ground Coffee/cafe molido"),
      c("K Cups", "K Cups/capsulas k"),
      c("Tea", "Tea/te"),
      c("Cereal", "Cereal"),
      c("Oatmeal", "Oatmeal/avena"),
      c("Pancakes", "Pancakes/panqueques"),
      c("Syrup", "Syrup/jarabe"),
    ],
  },
  {
    index: 26,
    stage: "dry",
    heading: "Row 5: drinks",
    options: [
      c("Drinks", "Drinks / bebidas"),
      c("Energy Drinks", "Energy Drinks/Bebidas energetics"),
      c("Juice", "Juice / jugo"),
    ],
  },
  {
    index: 27,
    stage: "fresh",
    heading: "Fresh & refrigerated",
    options: [
      c("Bread", "Bread/ Pan"),
      c("Milk", "Milk/ Leche"),
      c("Eggs", "Eggs/ Huevos"),
      c("Other Dairy (yogurt, etc.)", "Other Dairy (yogurt, etc.)/Otros productos lácteos (yogur)"),
      c("Pastries (Dessert)", "Pastries (Dessert)/Postres (Pasteles)"),
      c("Fresh Fruits", "Fresh Fruits/ Frutas frescas"),
      c("Fresh Vegetables", "Fresh Vegetables/ Vegetales frescos"),
      c("Non-Dairy Milk", "Non Dairy Milk/ Leche no láctea"),
      c("Juice", "Juice/jugo"),
    ],
  },
  {
    index: 32,
    stage: "frozen",
    heading: "Frozen meat & meals",
    options: [
      c("Beef", "Beef / Carne de res(vaca)"),
      c("Chicken", "Chicken / Pollo"),
      c("Fish", "Fish / Pescado"),
      c("Ground Turkey", "Ground Turkey/pavo molido"),
      c("Pork", "Pork / Cerdo (puerco)"),
      c("Sausage", "Sausage / Salchica (chorizo)"),
      c("Prepared Meals (Pizza, Lasagna, etc.)", "Prepared Meals (Pizza, Lasagna, etc.) / Comidas Preparadas"),
      c("Gluten Free Prepared Meals", "Gluten Free Prepared Meals / Comidas preparadas sin gluten"),
      c("Vegan Prepared Meals", "Vegan Prepared Meals/ Comidas preparadas veganas"),
      c("Frozen Vegetables", "Frozen vegetables/vegetales congelados"),
      c("Frozen Fruit", "Frozen Fruit/Fruta congelada"),
      c("Ice Cream", "Ice Cream/la leche helada"),
    ],
  },
];
