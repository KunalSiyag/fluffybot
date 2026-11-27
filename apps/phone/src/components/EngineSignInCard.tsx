import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { colors, styles } from "../theme";
import type { Bot, InstanceInfo, Session } from "../types";
import { Button } from "./Buttons";
import { ProviderSignIn, signInDescription } from "./ProviderSignIn";
import { notInstalled, phoneSignInMethod } from "./ProviderStatus";

interface EngineSignInCardProps {
  session: Session;
  bot: Bot;
  instance: InstanceInfo | null;
  onSucceeded: () => void;
}

export function EngineSignInCard({ session, bot, instance, onSucceeded }: EngineSignInCardProps) {
  const navigation = useNavigation();
  const openProviders = () => navigation.navigate("Providers");
  const canSignIn = instance !== null && instance.access !== "api" && instance.snapshot.state === "available" && phoneSignInMethod(instance) !== null;

  let body: ReactNode;
  if (!instance) {
    body = (
      <>
        <Text style={[styles.muted, cardStyles.message]}>{`The AI ${bot.name} uses isn't set up on this server.`}</Text>
        <Button label="Open AI providers" primary onPress={openProviders} style={cardStyles.button} />
      </>
    );
  } else if (instance.access === "api") {
    body = (
      <>
        <Text style={[styles.muted, cardStyles.message]}>{`${instance.displayName} needs an API key before ${bot.name} can answer.`}</Text>
        <Button label="Add its API key" primary onPress={openProviders} style={cardStyles.button} />
      </>
    );
  } else if (canSignIn) {
    body = (
      <View style={cardStyles.flow}>
        <Text style={styles.muted}>{signInDescription(instance)}</Text>
        <ProviderSignIn key={instance.instanceId} session={session} instance={instance} onSignedIn={onSucceeded} />
      </View>
    );
  } else if (notInstalled(instance)) {
    body = (
      <>
        <Text style={[styles.muted, cardStyles.message]}>{`${instance.displayName} isn't installed on your FluffyBot server yet.`}</Text>
        <Button label="Open AI providers" primary onPress={openProviders} style={cardStyles.button} />
      </>
    );
  } else {
    const reason = instance.snapshot.authenticationUnavailableReason || (instance.snapshot.state === "unavailable" ? instance.snapshot.reason : "");
    body = (
      <>
        <Text style={[styles.muted, cardStyles.message]}>{reason || "Sign in to this engine on the computer running FluffyBot."}</Text>
        <Button label="Open AI providers" onPress={openProviders} style={cardStyles.button} />
      </>
    );
  }

  return (
    <View style={cardStyles.card}>
      <Text style={cardStyles.title}>{`${bot.name} needs a sign-in`}</Text>
      {instance ? <Text style={styles.subtitle}>{instance.displayName}</Text> : null}
      {body}
    </View>
  );
}

const cardStyles = StyleSheet.create({
  card: {
    marginHorizontal: 12,
    marginTop: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  title: { color: colors.text, fontSize: 16, fontWeight: "700" },
  message: { marginTop: 10 },
  flow: { marginTop: 12, gap: 12 },
  button: { marginTop: 12, alignSelf: "flex-start" },
});
