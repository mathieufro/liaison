// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme {
                Scaffold { insets ->
                    HomeScreen(homeState(), Modifier.padding(insets))
                }
            }
        }
    }
}

@Composable
fun HomeScreen(state: HomeState, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(stringResource(R.string.native_home_title), style = MaterialTheme.typography.headlineMedium)
        Text(stringResource(R.string.native_home_coreVersion, state.coreVersion), style = MaterialTheme.typography.bodyMedium)
    }
}

@Preview
@Composable
private fun HomeScreenPreview() {
    MaterialTheme { HomeScreen(homeState()) }
}
