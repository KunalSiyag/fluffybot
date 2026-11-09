import { Platform, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";

export function MessageText({ text }: { text: string }) {
  const parts = text.split(/(```[\s\S]*?```)/g).filter(Boolean);
  return (
    <View style={messageStyles.wrapper}>
      {parts.map((part, index) => {
        if (part.startsWith("```") && part.endsWith("```")) {
          const code = part.slice(3, -3).replace(/^[^\n]*\n/, "").replace(/\n$/, "");
          return (
            <View key={`${index}-${part.slice(0, 10)}`} style={messageStyles.codeBlock}>
              <Text style={messageStyles.code}>{code}</Text>
            </View>
          );
        }
        return <Text key={`${index}-${part.slice(0, 10)}`} style={messageStyles.text}>{part}</Text>;
      })}
    </View>
  );
}

const messageStyles = StyleSheet.create({
  wrapper: { gap: 8 },
  text: { color: colors.text, fontSize: 15, lineHeight: 22 },
  codeBlock: { backgroundColor: "#090b10", borderRadius: 8, padding: 10, marginVertical: 3 },
  code: {
    color: "#d6e6ff",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 13,
    lineHeight: 19,
  },
});
