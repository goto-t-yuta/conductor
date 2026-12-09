import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import type { Code, Construct, Extension, State, Tokenizer } from "micromark-util-types";
import type { Processor } from "unified";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    conductorMath: "conductorMath";
    conductorMathDelimiter: "conductorMathDelimiter";
    conductorMathLineEnding: "conductorMathLineEnding";
    conductorMathData: "conductorMathData";
  }
}

const isDigit = (code: Code) => code !== null && code >= 48 && code <= 57;
const isLineEnding = (code: Code) => code === -5 || code === -4 || code === -3;

/**
 * Keep the upstream dollar grammar, but require non-whitespace inner boundaries
 * and no adjacent digits for single dollars. In particular `$100 and $200` must
 * not consume Markdown between two prices. Reject during tokenization so that
 * emphasis, links, and subsequent real math can still be parsed normally.
 */
function guardCurrency(construct: Construct): Construct {
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      const start = this.now();
      const previous = this.previous;
      return construct.tokenize.call(this, effects, (code) => {
        const source = this.sliceSerialize({ start, end: this.now() });
        if (!source.startsWith("$$")) {
          const value = source.slice(1, -1);
          // Japanese prose often has no spaces: `$100、式$x$` is a price
          // followed by math, not a formula containing `100、式`.
          const amountThenProse = /^[+-]?\d[\d,.]*[、。・（）\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(value);
          if (!value || /^\s|\s$/.test(value) || amountThenProse || isDigit(previous) || isDigit(code)) {
            return nok(code);
          }
        }
        return ok(code);
      }, nok);
    },
  };
}

/** Runs before CommonMark's characterEscape, only in Markdown text contexts. */
const tokenizeLatex: Tokenizer = function (effects, ok, nok) {
  const self = this;
  const start = this.now();
  let closing: number;
  let hasContent = false;
  let afterLineEnding = false;
  let dataOpen = true;

  return (code) => {
    effects.enter("conductorMath");
    effects.enter("conductorMathData");
    effects.consume(code);
    return open;
  };

  function open(code: Code): State | undefined {
    if (code !== 40 && code !== 91) return nok(code);
    closing = code === 40 ? 41 : 93;
    effects.consume(code);
    return inside;
  }

  function inside(code: Code): State | undefined {
    // An incomplete expression must not swallow another paragraph while streaming.
    if (code === null || (afterLineEnding && isLineEnding(code))) return nok(code);
    if (isLineEnding(code)) {
      afterLineEnding = true;
      // micromark needs one void event per line to join text chunks in lists,
      // blockquotes and paragraphs. The value is taken from the complete token.
      if (dataOpen) effects.exit("conductorMathData");
      dataOpen = false;
      effects.enter("conductorMathLineEnding");
      effects.consume(code);
      effects.exit("conductorMathLineEnding");
      return inside;
    }
    if (!dataOpen) {
      effects.enter("conductorMathData");
      dataOpen = true;
    }
    if (code !== 32 && code !== -1 && code !== -2) afterLineEnding = false;
    if (code === 92) {
      effects.consume(code);
      return afterSlash;
    }
    if (code > 32) hasContent = true;
    effects.consume(code);
    return inside;
  }

  function afterSlash(code: Code): State | undefined {
    if (code === closing && hasContent) {
      const source = self.sliceSerialize({ start, end: self.now() });
      // A partial opener must not steal a closing marker from code or a link.
      if (/`|\[[^\]\r\n]*\]\(/.test(source)) return nok(code);
      effects.consume(code);
      effects.exit("conductorMathData");
      effects.exit("conductorMath");
      return ok;
    }
    // Consume escaped slashes together: LaTeX `\\` must not close a delimiter.
    if (code === 92) {
      hasContent = true;
      effects.consume(code);
      return inside;
    }
    // A new opening delimiter means the previous expression was incomplete.
    if (code === 40 || code === 91) return nok(code);
    return inside(code);
  }
};

/** Preserve an unfinished opener verbatim until a later streaming render closes it. */
const tokenizeLiteralDelimiter: Tokenizer = function (effects, ok, nok) {
  return (code) => {
    effects.enter("conductorMathDelimiter");
    effects.consume(code);
    return (next) => {
      if (next !== 40 && next !== 91) return nok(next);
      effects.consume(next);
      effects.exit("conductorMathDelimiter");
      return ok;
    };
  };
};

/**
 * Extend the same micromark/mdast math grammar used by remark-math. Parsing at
 * this stage protects code, URLs and escaped backslashes without source rewrites
 * or changes to stored chat messages, and works inside emphasis and GFM cells.
 */
export function remarkConductorMath(this: Processor) {
  const data = this.data() as {
    micromarkExtensions?: Extension[];
    fromMarkdownExtensions?: ReturnType<typeof mathFromMarkdown>[];
  };
  const syntax = math();
  syntax.text = {
    ...syntax.text,
    36: guardCurrency(syntax.text![36] as Construct),
    92: [
      { name: "conductorMath", tokenize: tokenizeLatex },
      { name: "conductorMathDelimiter", tokenize: tokenizeLiteralDelimiter },
    ],
  };
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(mathFromMarkdown(), {
    enter: {
      conductorMath(token) {
        const source = this.sliceSerialize(token);
        const value = source.slice(2, -2).trim();
        this.enter({
          type: "inlineMath",
          value,
          data: {
            hName: "code",
            hProperties: { className: ["language-math", source.startsWith("\\[") ? "math-display" : "math-inline"] },
            hChildren: [{ type: "text", value }],
          },
        }, token);
      },
      conductorMathDelimiter(token) {
        this.enter({ type: "text", value: this.sliceSerialize(token) }, token);
      },
    },
    exit: {
      conductorMath(token) { this.exit(token); },
      conductorMathDelimiter(token) { this.exit(token); },
    },
  });
}
