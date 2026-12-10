import "@typespec/http";

using Http;

/**
 * The three shapes `@typespec/openapi3` 1.18 publishes differently from 1.17, each sent as a tool
 * argument: a tuple, a named list, and an enum member renamed with `@encodedName`. See
 * `inputschema.test.ts`.
 */
@service(#{ title: "Bookshop" })
namespace Bookshop;

/** Strings once encoded: a name, a value renamed, and an integer renamed to a string. */
enum Stock {
  inStock,
  @encodedName("application/json", "backorder") delayed: "delayed",
  @encodedName("application/json", "discontinued") RETIRED: 2,
}

/** Every integer member renamed: a string enum on the wire. */
enum Binding {
  @encodedName("application/json", "hardcover") HARDCOVER: 1,
  @encodedName("application/json", "paperback") PAPERBACK: 2,
}

/** A discriminated base dispatched on that string enum. */
@discriminator("binding")
model Edition {
  binding: Binding;
}

model Hardback extends Edition {
  binding: Binding.HARDCOVER;
  jacket: boolean;
}

model Softback extends Edition {
  binding: Binding.PAPERBACK;
}

model Tag {
  label: string;
}

/** A named list of a model the create below does not reshape. */
model Tags is Tag[];

model Label {
  @visibility(Lifecycle.Read) id: string;
  text: string;
}

/** A named list of a model the create below does reshape. */
model Labels is Label[];

model Book {
  title: string;
  stock: Stock;
  /** A default is published encoded, as the member it names is. */
  restock?: Stock = Stock.RETIRED;
  edition: Edition;
  /** A shelf and a slot on it. */
  place: [int32, string];
  tags: Tags;
  labels: Labels;
}

@route("/books") @post op createBook(@body book: Book): void;
@route("/stock") @get op findByStock(@query stock: Stock, @query binding?: Binding): void;
