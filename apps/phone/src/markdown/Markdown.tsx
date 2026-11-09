import * as Clipboard from "expo-clipboard";
import { memo, useMemo, useState, type ReactNode } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View, type TextStyle } from "react-native";
import { tap } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { colors, fonts } from "../theme";
import { parseBlocks, type Block, type Inline } from "./parse";

function renderInline(nodes: Inline[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}.${index}`;
    switch (node.type) {
      case "text":
        return node.text;
      case "code":
        return <Text key={key} style={markdownStyles.inlineCode}>{node.text}</Text>;
      case "strong":
        return <Text key={key} style={markdownStyles.strong}>{renderInline(node.children, key)}</Text>;
      case "em":
        return <Text key={key} style={markdownStyles.em}>{renderInline(node.children, key)}</Text>;
      case "del":
        return <Text key={key} style={markdownStyles.del}>{renderInline(node.children, key)}</Text>;
      case "link":
        return (
          <Text
            key={key}
            style={markdownStyles.link}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(node.href).catch(() => undefined)}
          >
            {renderInline(node.children, key)}
          </Text>
        );
    }
  });
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    tap();
    await Clipboard.setStringAsync(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <View style={markdownStyles.codeBlock}>
      <View style={markdownStyles.codeHeader}>
        <Text style={markdownStyles.codeLang}>{lang}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Copy code" hitSlop={10} onPress={() => void copy()}>
          <Icon name={copied ? "checkmark" : "copy-outline"} size={18} color={colors.muted} />
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Text selectable style={markdownStyles.code}>{text}</Text>
      </ScrollView>
    </View>
  );
}

function BlockView({ block, path, textStyle }: { block: Block; path: string; textStyle?: TextStyle }) {
  switch (block.type) {
    case "paragraph":
      return <Text selectable style={[markdownStyles.paragraph, textStyle]}>{renderInline(block.inline, path)}</Text>;
    case "heading":
      return (
        <Text style={[markdownStyles.paragraph, textStyle, markdownStyles.heading, block.level <= 2 && markdownStyles.headingLarge]}>
          {renderInline(block.inline, path)}
        </Text>
      );
    case "code":
      return <CodeBlock lang={block.lang} text={block.text} />;
    case "rule":
      return <View style={markdownStyles.rule} />;
    case "quote":
      return (
        <View style={markdownStyles.quote}>
          <Blocks blocks={block.children} path={path} textStyle={{ color: colors.secondary }} />
        </View>
      );
    case "list":
      return (
        <View style={markdownStyles.list}>
          {block.items.map((item, index) => (
            <View key={`${path}.${index}`} style={markdownStyles.listItem}>
              {item.checked !== undefined ? (
                <Icon name={item.checked ? "checkbox" : "square-outline"} size={18} color={item.checked ? colors.accent : colors.muted} />
              ) : (
                <Text style={[markdownStyles.paragraph, textStyle, markdownStyles.bullet]}>
                  {block.ordered ? `${block.start + index}.` : "•"}
                </Text>
              )}
              <View style={markdownStyles.listBody}>
                <Blocks blocks={item.children} path={`${path}.${index}`} textStyle={textStyle} />
              </View>
            </View>
          ))}
        </View>
      );
    case "table":
      return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={markdownStyles.tableScroll}>
          <View style={markdownStyles.table}>
            {[block.header, ...block.rows].map((row, rowIndex) => (
              <View key={`${path}.${rowIndex}`} style={[markdownStyles.tableRow, rowIndex === 0 && markdownStyles.tableHead]}>
                {row.map((cell, cellIndex) => (
                  <Text key={cellIndex} style={[markdownStyles.tableCell, rowIndex === 0 && markdownStyles.strong]}>
                    {renderInline(cell, `${path}.${rowIndex}.${cellIndex}`)}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
  }
}

function Blocks({ blocks, path, textStyle }: { blocks: Block[]; path: string; textStyle?: TextStyle }) {
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView key={`${path}.${index}`} block={block} path={`${path}.${index}`} textStyle={textStyle} />
      ))}
    </>
  );
}

export const Markdown = memo(function Markdown({ text, textStyle }: { text: string; textStyle?: TextStyle }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return (
    <View style={markdownStyles.root}>
      <Blocks blocks={blocks} path="b" textStyle={textStyle} />
    </View>
  );
});

const markdownStyles = StyleSheet.create({
  root: { gap: 10 },
  paragraph: { color: colors.text, fontSize: 17, lineHeight: 25 },
  heading: { fontWeight: "700", fontSize: 18, lineHeight: 25 },
  headingLarge: { fontSize: 20, lineHeight: 27 },
  strong: { fontWeight: "700" },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  link: { color: colors.text, textDecorationLine: "underline" },
  inlineCode: { fontFamily: fonts.mono, fontSize: 15, backgroundColor: "#ffffff14", color: colors.text },
  codeBlock: { backgroundColor: colors.code, borderRadius: 14, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff12" },
  codeHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 24, marginBottom: 4 },
  codeLang: { color: colors.muted, fontSize: 12.5 },
  code: { fontFamily: fonts.mono, fontSize: 14, lineHeight: 21, color: "#d9d9d9" },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: 4 },
  quote: { borderLeftWidth: 3, borderLeftColor: colors.border, paddingLeft: 12, gap: 8 },
  list: { gap: 6 },
  listItem: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  bullet: { minWidth: 16, color: colors.secondary },
  listBody: { flex: 1, minWidth: 0, gap: 6 },
  tableScroll: { flexGrow: 0 },
  table: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: "hidden" },
  tableRow: { flexDirection: "row" },
  tableHead: { backgroundColor: "#ffffff0c" },
  tableCell: { color: colors.text, fontSize: 15, lineHeight: 21, paddingHorizontal: 12, paddingVertical: 8, minWidth: 90, maxWidth: 240, borderRightWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
});
