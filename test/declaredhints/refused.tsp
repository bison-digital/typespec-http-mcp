import "@typespec/http";
import "@typespec/openapi";

using Http;
using OpenAPI;

/** Each way `x-mcp-annotations` can't be read as tool hints, one operation apiece. */
@service(#{ title: "Refusals" })
namespace Refusals;

model Book {
  id: string;
}

@route("/derived")
@put
@doc("States a hint its method already states.")
@extension("x-mcp-annotations", #{ readOnlyHint: true })
op updateBook(@body book: Book): Book;

@route("/unknown")
@put
@doc("States a title, which comes from the summary.")
@extension("x-mcp-annotations", #{ title: "Move" })
op moveBook(@body book: Book): Book;

@route("/text")
@put
@doc("States a hint as text.")
@extension("x-mcp-annotations", #{ openWorldHint: "no" })
op tagBook(@body book: Book): Book;

@route("/scalar")
@put
@doc("States the hints as one word.")
@extension("x-mcp-annotations", "no")
op releaseBook(@body book: Book): Book;

@route("/safe")
@get
@doc("Calls a read destructive.")
@extension("x-mcp-annotations", #{ destructiveHint: true })
op readShelf(): Book;

@route("/books/{id}")
@delete
@doc("Calls a delete additive.")
@extension("x-mcp-annotations", #{ destructiveHint: false })
op deleteBook(@path id: string): void;
