import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/**
 * Tool hints an operation states in `x-mcp-annotations`, for what its method can't tell: whether a
 * write only adds, and whether it reaches beyond the service. The method still says whether it reads
 * and whether a repeat changes anything.
 */
@service(#{ title: "Bookshop" })
namespace Bookshop;

model Book {
  id: string;
  title: string;
}

model Shelf {
  id: string;
  name: string;
}

@route("/books")
@put
@summary("Shelve a book")
@doc("Adds a book to the shelf, or finds it there already.")
@extension("x-mcp-annotations", #{ destructiveHint: false, openWorldHint: false })
op shelveBook(@body book: Book): Book;

@route("/shelves/{id}")
@get
@summary("Read a shelf")
@doc("Reads one shelf.")
@extension("x-mcp-annotations", #{ openWorldHint: false })
op readShelf(@path id: string): Shelf;

@route("/books/{id}")
@delete
@summary("Delete a book")
@doc("Removes a book from the shelf for good.")
@extension("x-mcp-annotations", #{ destructiveHint: true, openWorldHint: false })
op deleteBook(@path id: string): void;

@route("/orders")
@post
@summary("Order a \"new\" book")
@doc("Orders a copy of a book from the publisher.")
op createBook(@body book: Book): Book;
