import { router } from 'expo-router';
import { Brand, Screen } from '@/components/Screen';
import { Button, Card, H2, T } from '@/components/ui';

export default function NotFound() {
  return (
    <Screen>
      <Brand />
      <Card style={{ alignItems: 'center', paddingVertical: 40 }}>
        <T size={40}>🔍</T>
        <H2 style={{ textAlign: 'center', marginTop: 8 }}>This page doesn&apos;t exist (check the link).</H2>
        <Button variant="primary" title="Create a new event" style={{ marginTop: 18 }} onPress={() => router.replace('/')} />
      </Card>
    </Screen>
  );
}
